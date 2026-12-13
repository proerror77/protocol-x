// Exercise overlay. Leave the ordinary decline/reassign transition unchanged.
export function handoff(doc) {
  const leg = doc.objectTypes.find(t=>t.apiName==='TransferLeg');
  const process = doc.objectTypes.find(t=>t.apiName==='TransferLegDispatchStateLog');
  const replace = doc.actionTypes.find(t=>t.apiName==='ReassignDriver');
  const ref = replace.parameters.properties.transfer;
  const parameter = name=>({parameter:name});
  leg.properties.pendingDriverId = {description:'Candidate awaiting release by current driver',
    schema:{type:['string','null']},required:false};
  process.machinery.transitions.push({from:'acknowledged',to:'assigned',action:'ReleaseToDriver',
    execution:{subject:'transfer'}});
  const guard = {type:'object',additionalProperties:false,
    properties:{transfer:ref,membership:ref,step:{type:'string'}},required:['transfer','membership','step']};
  doc.functionTypes.push({apiName:'CanHandoff',description:'Validate exact current and proposed drivers',
    parameters:guard,returns:{type:'boolean'}});
  for(const name of ['RequestHandoff','WithdrawHandoff','ReleaseToDriver']) {
    const action = structuredClone(replace);
    action.apiName=name;
    action.description='Synthetic acknowledged transfer handoff: '+name;
    action.submissionCriteria[0]={function:'CanHandoff',arguments:{
      transfer:parameter('transfer'),membership:parameter('driverMembership'),step:{literal:name}},
      message:'Handoff no longer available for this driver or revision'};
    const edit=action.rules[0];
    if(name==='ReleaseToDriver') {
      edit.properties.pendingDriverId={literal:null};
    } else {
      action.rules=[edit];
      edit.properties={pendingDriverId:name==='RequestHandoff'?{parameter:'driver',path:['id']}:{literal:null}};
    }
    doc.actionTypes.push(action);
  }
}
