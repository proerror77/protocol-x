const text = {type:'string', minLength:1};
const integer = {type:'integer', minimum:1};
const date = {type:'string',format:'date-time'};
const record = properties => ({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const optional = schema => ({anyOf:[schema,{type:'null'}]});
const coordinates = {
  latitude:{type:'number',minimum:22.1,maximum:22.6},
  longitude:{type:'number',minimum:113.8,maximum:114.5},
};
const site = optional(record({id:text,name:text,...coordinates}));
const parameters = {eventId:text,transferId:text};

export const definition = {
  apiName:'ReadTransferContext',
  description:'Read verified task links, operational gaps and current scoped position for a transfer.',
  parameters:record(parameters),
  returns:record({
    ...parameters,revision:integer,dispatchState:text,passengers:integer,
    driver:optional(record({id:text,callsign:text,role:text,suspended:{type:'boolean'}})),
    vehicle:optional(record({id:text,callsign:text,seats:integer,readiness:text})),
    origin:site,destination:site,meetingName:optional(text),hotelName:optional(text),
    position:optional(record({subject:{type:'string',enum:['vehicle','person']},...coordinates,observedAt:date,staleAt:date})),
    gaps:{type:'array',items:text},
  }),
};

// Serialized into the standalone installation. Only selected fields are read, never guest details.
export async function readTransferContext({eventId,transferId},{objects}) {
  const event = {type:'Event',id:eventId};
  const gaps = [];
  const linked = async (object,link,type,where,select,limit=2,intervalOverlap) => {
    const page = await objects.query({type,from:{object,link},where,select:['id',...select],limit,
      ...(intervalOverlap ? {intervalOverlap} : {})});
    if (page.cursor || page.items.some(({ref,properties:p}) =>
      ref.type!==type || p.id!==ref.id || Object.keys(where).some(key=>p[key]!==where[key]))) return null;
    return page.items;
  };
  const one = async (...args) => {
    const rows = await linked(...args);
    return rows?.length===1 ? rows[0] : null;
  };
  const load = () => one(event,'transferLegs','TransferLeg',{id:transferId,eventId},
    ['eventId','driverId','vehicleId','passengers','dispatchState','originSiteId','destinationSiteId']);
  const leg = await load();
  if (!leg) throw Error('接驳任务与活动关联未核实');
  const {driverId,vehicleId,passengers,dispatchState,originSiteId,destinationSiteId} = leg.properties;
  const hasText = value => typeof value==='string' && value.trim().length>0;
  const inRegion = ({latitude:y,longitude:x}) =>
    Number.isFinite(x) && Number.isFinite(y) && x>=113.8 && x<=114.5 && y>=22.1 && y<=22.6;
  const linkedId = (source,link,type,id) => one(source,link,type,{id},[]);
  const member = hasText(driverId) && await one(event,'memberships','EventMembership',
    {eventId,personId:driverId},['eventId','personId','callsign','role','suspended']);
  let driver = null;
  if (member && await linkedId(leg.ref,'driver','Person',driverId) &&
      await linkedId(member.ref,'person','Person',driverId)) {
    const {callsign,role,suspended}=member.properties;
    if (hasText(callsign) && hasText(role) && typeof suspended==='boolean')
      driver={id:driverId,callsign,role,suspended};
  }
  if (!driver) gaps.push('人员或活动成员关联未核实');
  else {
    if (driver.suspended) gaps.push('活动成员已停用');
    if (driver.role!=='driver') gaps.push('关联人员未登记为司机');
  }

  let vehicle = null;
  if (hasText(vehicleId) && await linkedId(event,'vehicles','Vehicle',vehicleId)) {
    const row=await one(leg.ref,'vehicle','Vehicle',{id:vehicleId},['callsign','seats','readiness']);
    if (row) {
      const {callsign,seats,readiness}=row.properties;
      if (hasText(callsign) && Number.isInteger(seats) && seats>0 && hasText(readiness))
        vehicle={id:vehicleId,callsign,seats,readiness};
    }
  }
  if (!vehicle) gaps.push(vehicleId?'车辆与活动关联未核实':'尚未分配车辆');
  else {
    if (vehicle.readiness!=='available') gaps.push('车辆当前不可用');
    if (vehicle.seats<passengers) gaps.push('车辆座位不足');
  }

  async function endpoint(link,id,label) {
    if (!hasText(id)) {
      gaps.push(label+'未绑定');
      return null;
    }
    const item=await one(leg.ref,link,'Site',{id},['name','latitude','longitude']);
    if (item && hasText(item.properties.name) && inRegion(item.properties)) {
      const {name,latitude,longitude}=item.properties;
      const placeholder=(latitude===22.308 && longitude===113.9185) || (latitude===22.2855 && longitude===114.1577);
      if (!placeholder || id.startsWith('toc-manual-')) return {id,name,latitude,longitude};
    }
    gaps.push(label+'已有记录，位置或关联待核实');
    return null;
  }
  const origin=await endpoint('originSite',originSiteId,'起点');
  const destination=await endpoint('destinationSite',destinationSiteId,'终点');
  if (origin && destination && origin.latitude===destination.latitude && origin.longitude===destination.longitude)
    gaps.push('起终点重合，请核实');

  // Meeting and hotel records may contain shared legacy coordinates. Expose names only.
  const nameOnly=async (object,link,id,kind)=>{
    const row=hasText(id) && await one(object,link,'Site',{id,kind},['kind','name']);
    return hasText(row?.properties?.name) ? row.properties.name : null;
  };
  let meetingName=null,hotelName=null;
  const plan=await one(leg.ref,'arrivalPlan','ArrivalPlan',{eventId,transferLegId:transferId},
    ['eventId','transferLegId','meetingPointSiteId']);
  if (plan && await linkedId(plan.ref,'event','Event',eventId)) {
    meetingName=await nameOnly(plan.ref,'meetingPointSite',plan.properties.meetingPointSiteId,'meeting_point');
    const stay=await one(plan.ref,'hotelStays','HotelStay',{eventId,arrivalPlanId:plan.ref.id},
      ['eventId','arrivalPlanId','hotelSiteId']);
    if (stay && await linkedId(stay.ref,'event','Event',eventId))
      hotelName=await nameOnly(stay.ref,'hotelSite',stay.properties.hotelSiteId,'hotel');
  }

  let position=null;
  for (const [subject,id] of [['vehicle',vehicle?.id],['person',!driver?.suspended && driver?.id]]) {
    if (!id) continue;
    const key=subject+'Id';
    // Filter before pagination so expired history cannot hide a live observation.
    const instant=Date.now();
    const window={start:'observedAt',end:'staleAt',from:new Date(instant).toISOString(),
      until:new Date(instant+1).toISOString()};
    const rows=await linked(event,'takObservations','TakObservation',
      {eventId,[key]:id,category:'position',confirmationState:'confirmed'},
      ['eventId','personId','vehicleId','category','confirmationState','sourceSystem','cotUid',
       'latitude','longitude','observedAt','staleAt'],100,window);
    if (!rows) { gaps.push('定位观测不完整'); break; }
    const now=Date.now();
    const fresh=rows.filter(({properties:p}) =>
      hasText(p.sourceSystem) && hasText(p.cotUid) &&
      !/demo|synthetic|exercise|fixture|simulat|test|replay/i.test(p.sourceSystem+' '+p.cotUid) &&
      !/^golf-hk-(?:car-0[235]|staff-[ab])$/i.test(p.cotUid.trim()) &&
      !p[subject==='vehicle'?'personId':'vehicleId'] && inRegion(p) &&
      Date.parse(p.observedAt)<=now && now<Date.parse(p.staleAt));
    if (!fresh.length) continue;
    if (fresh.length!==1) { gaps.push('存在多条有效定位，请核实'); break; }
    const row=fresh[0];
    if (!await linkedId(row.ref,subject,subject==='vehicle'?'Vehicle':'Person',id)) break;
    const {latitude,longitude,observedAt,staleAt}=row.properties;
    position={subject,latitude,longitude,observedAt,staleAt};
    break;
  }
  if ((await load())?.revision!==leg.revision) throw Error('接驳任务读取期间已变化，请重试');
  if (position && Date.parse(position.staleAt)<=Date.now()) position=null;
  if (!position) gaps.push('暂无可核实的现场定位');
  return {eventId,transferId,revision:leg.revision,dispatchState,passengers,driver,vehicle,
    origin,destination,meetingName,hotelName,position,gaps};
}
