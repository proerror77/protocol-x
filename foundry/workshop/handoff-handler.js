  base.handlers.set('CanHandoff',async ({transfer,membership,step},{objects})=>{
    const {properties:task}=await objects.read(transfer);
    const {properties:member}=await objects.read(membership);
    if(task.eventId!=='hk-exercise' || task.sourceSystem!=='synthetic' || task.dispatchState!=='acknowledged'
      || member.eventId!==task.eventId || member.role!=='driver' || member.suspended!==false
      || member.personId===task.driverId) return false;
    if(step==='RequestHandoff') return !task.pendingDriverId;
    return ['WithdrawHandoff','ReleaseToDriver'].includes(step) && task.pendingDriverId===member.personId;
  });
