export const states=['fresh','degraded','expired','unavailable','disabled'];
export const keys=['weather','nowcast','sky','tak'];
export const header='id,source,observedAt,expiresAt,status,synthetic,payload,digest';
const string={type:'string',minLength:1};
const enumeration=values=>({type:'string',enum:values});
const date={type:'string',format:'date-time'};
const fields={id:enumeration(keys),source:string,observedAt:date,expiresAt:date,status:enumeration(states),
  synthetic:enumeration(['yes','no']),payload:{...string,maxLength:750000},digest:{type:'string',pattern:'^[a-f0-9]{64}$'}};
export function addLayers(doc,addProcessLogs) {
  const properties=Object.fromEntries(Object.entries(fields).map(([k,schema])=>[k,{description:'Layer '+k,schema,required:true}]));
  doc.objectTypes.push({apiName:'MapLayerFrame',displayName:'Map layer frame',description:'Validated point or forecast batch',
    primaryKey:'id',titleProperty:'source',properties,interfaces:{}});
  doc.dataSources.push({apiName:'MapFeed',objectType:'MapLayerFrame',function:'ReadMapFeed',
    properties:Object.fromEntries(Object.keys(fields).map(k=>[k,k]))});
  for(const name of ['ReadMapFeed','ReadMapLayers']) doc.functionTypes.push({
    apiName:name,description:'Read authorized map source frames with effective expiry',parameters:{type:'object',properties:{},additionalProperties:false},returns:{type:'object'}});
  addProcessLogs(doc,[{type:'MapLayerFrame',property:'status'}]);
  doc.objectTypes.at(-1).machinery={states:states.map(name=>({name})),
    transitions:[null,...states].flatMap(from=>states.filter(to=>to!==from).map(to=>({from,to})))};
}
export const pipeline=version=>({alias:'mapLayers',name:'map-layer-frames',version,targetDatasource:'MapFeed',
  definition:{primaryInput:'raw',inputs:[{alias:'raw',connectionName:'map-feed'}],
    steps:[{id:'normalize',kind:'normalize',rules:[{field:'source',trim:true}]}],
    expectations:[
      {name:'key',kind:'primary_key',field:'id'},
      {name:'layer',kind:'enum_in',field:'id',values:keys},
      {name:'health',kind:'enum_in',field:'status',values:states},
      {name:'origin',kind:'enum_in',field:'synthetic',values:['yes','no']},
      {name:'digest',kind:'regex',field:'digest',pattern:'^[a-f0-9]{64}$'},
      {name:'payload',kind:'not_null',field:'payload'},
      {name:'complete',kind:'row_count_bounds',minRows:4,maxRows:4,maxQuarantineRatio:0,onFailure:'abort_build'},
    ]}});
