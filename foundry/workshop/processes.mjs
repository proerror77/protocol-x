// Parallel handoff tracks responsibility separately from the vehicle dispatch state.
export function processes(doc, addProcessLogs) {
  const object = name=>doc.objectTypes.find(t=>t.apiName===name);
  const action = name=>doc.actionTypes.find(t=>t.apiName===name);
  const dispatch = object('TransferLegDispatchStateLog').machinery;
  const handoff = 'TransferLegHandoffStateLog';
  const review = 'RouteImpactReviewStateLog';
  object('TransferLeg').properties.handoffState = {
    description:'Transfer of responsibility',required:false,
    schema:{type:'string',enum:['idle','requested','released','closed']},
  };
  object('RouteImpact').properties.reviewState.schema={type:'string',enum:['pending','approved','rejected']};
  addProcessLogs(doc,[{type:'TransferLeg',property:'handoffState'},{type:'RouteImpact',property:'reviewState'}]);
  const edge=(from,to,action,subject,requires=[])=>({from,to,action,
    ...(subject?{execution:{subject,requires}}:{})});
  const requireState=(process,state,link)=>({process,states:[state],match:'all',...(link?{link}:{})});
  dispatch.transitions.unshift(edge(null,'assigned','CreateTransferLeg'));
  dispatch.parallel=[handoff];
  dispatch.subprocesses.push({link:'routeImpacts',process:review});
  for(const transition of dispatch.transitions) {
    if(transition.action==='ReleaseToDriver') transition.execution.requires=[requireState(handoff,'requested')];
    if(transition.action==='CompleteTransfer') transition.execution.requires=[requireState(handoff,'idle')];
  }
  for(const [name,state] of Object.entries({
    CreateTransferLeg:'released', ReassignDriver:'released', CompleteTransfer:'closed', RequestHandoff:'requested', WithdrawHandoff:'idle',
    ReleaseToDriver:'released', AcceptTransfer:'idle', CancelTransferLeg:'closed', DeclineTransfer:'closed',
  })) {
    const edit = action(name).rules.find(r=>r.op==='editObject'||r.op==='createObject');
    edit.properties.handoffState={literal:state};
    if(name==='CancelTransferLeg') edit.properties.pendingDriverId={literal:null};
  }
  object(handoff).machinery={
    states:[{name:'idle'},{name:'requested',dwellSeconds:300},{name:'released',dwellSeconds:900},{name:'closed'}],
    transitions:[
      edge(null,'released','CreateTransferLeg'),
      edge('closed','released','ReassignDriver'),
      edge('idle','requested','RequestHandoff','transfer'),
      edge('requested','idle','WithdrawHandoff','transfer'),
      edge('requested','released','ReleaseToDriver'),
      edge('released','idle','AcceptTransfer'),
      edge('released','closed','DeclineTransfer'),
      edge('idle','closed','CompleteTransfer'),
      ...['idle','released','requested'].map(state=>edge(state,'closed','CancelTransferLeg')),
    ],
  };
  object(review).machinery={
    states:[{name:'pending',dwellSeconds:300},{name:'approved',terminal:true},{name:'rejected',terminal:true}],
    transitions:[edge(null,'pending','ProposeShuttleRoute'),...['approved','rejected'].map(state=>edge('pending',state,
      state==='approved'?'ApproveShuttleRoute':'RejectShuttleRoute','impact',[
        requireState('TransferLegDispatchStateLog','acknowledged','transfer'),
        requireState(handoff,'idle','transfer'),
      ]))],
  };
}
