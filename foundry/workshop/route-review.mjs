// Extend the existing RouteImpact and its transfer link only in the synthetic exercise.
export function routeReview(doc) {
  const type = name => doc.objectTypes.find(t=>t.apiName===name);
  const plan=type('RouteImpact');
  const leg=type('TransferLeg');
  const register=structuredClone(doc.actionTypes.find(a=>a.apiName==='RegisterShuttleRoute'));
  const ref=register.parameters.properties.transfer;
  const revision={type:'integer',minimum:1};
  const param=parameter=>({parameter});
  const id=parameter=>({parameter,path:['id']});
  const literal=value=>({literal:value});
  const optional=(description,schema)=>({description,schema,required:false});
  const time={type:'string',format:'date-time'};
  const text={type:'string',minLength:1};
  leg.properties.approvedRouteId=optional('Last approved rehearsal route',text);
  const extras={taskRevision:revision, geometry:{...text,maxLength:500000}, validUntil:time};
  for(const [name,schema] of Object.entries({...extras,reviewState:text,reviewedAt:time})) {
    plan.properties[name]=optional('Route review '+name,schema);
  }
  register.apiName='ProposeShuttleRoute';
  register.description='Bind a frozen OSRM route to this exact synthetic task revision';
  Object.assign(register.parameters.properties, extras);
  register.parameters.required.push(...Object.keys(extras));
  const props=register.rules[0].properties;
  for(const name of Object.keys(extras)) props[name]=param(name);
  props.reviewState=literal('pending');
  const point={type:'object',additionalProperties:false,required:['latitude','longitude'],properties:{
    latitude:{type:'number',minimum:22.1,maximum:22.6},longitude:{type:'number',minimum:113.8,maximum:114.5}}};
  for(const [name,description,fields,required] of [
    ['ReadShuttleRouteBoard','Read route summaries, task revision and current review status',{},[]],
    ['ReadShuttleRoute','Read exact route geometry only for a valid review',{impact:ref},['impact']],
    ['PlanShuttleRoute','Calculate an OSRM route with authoritative transfer endpoints',{revision,via:point},['revision']],
  ]) doc.functionTypes.push({apiName:name,description,parameters:{type:'object',additionalProperties:false,
    properties:{transfer:ref,...fields},required:['transfer',...required]},returns:{type:'object'}});
  const guard=(name,args,parameters)=>{
    doc.functionTypes.push({apiName:name,description:'Validate active synthetic transfer and evidence',
      parameters:{type:'object',properties:parameters,additionalProperties:false,required:Object.keys(parameters)},
      returns:{type:'boolean'}});
    return [{function:name,arguments:args,message:'Stale or mismatched route. Replan before review.'}];
  };
  const args=Object.fromEntries(register.parameters.required.map(key=>[key,param(key)]));
  register.submissionCriteria=guard('CanProposeShuttleRoute',args,register.parameters.properties);
  doc.actionTypes.push(register);
  for(const [action,state] of [['ApproveShuttleRoute','approved'],['RejectShuttleRoute','rejected']]) {
    const inputs={transfer:ref,impact:ref,taskRevision:revision,expectedRevision:revision,reviewedAt:time};
    const rules=[{op:'editObject',object:param('impact'),expectedRevision:param('expectedRevision'),
      properties:{reviewState:literal(state),reviewedAt:param('reviewedAt')}}];
    if(state==='approved') rules.push({op:'editObject',object:param('transfer'),
      expectedRevision:param('taskRevision'),properties:{approvedRouteId:id('impact')}});
    const valid=guard('Can'+action, Object.fromEntries(Object.keys(inputs).map(k=>[k,param(k)])),inputs);
    doc.actionTypes.push({apiName:action,description:'Review an exact OSRM proposal without dispatch',
      parameters:{type:'object',properties:inputs,required:Object.keys(inputs),additionalProperties:false},
      objectParameters:{transfer:'TransferLeg',impact:'RouteImpact'},submissionCriteria:valid,rules,
      result:{type:'RouteImpact',id:id('impact')}});
  }
}
