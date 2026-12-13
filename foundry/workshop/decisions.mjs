// Self-contained overlay appended to the base registration for the isolated Workshop build.
export async function register() {
  const base = await registerBase();
  const producerOnly = async () => { throw Error("OutcomeFeed only accepts indexed snapshots"); };
  base.sources = new Map([["OutcomeFeed",{assertCurrent:producerOnly,apply:producerOnly}]]);
  base.handlers.set('ReadTransferOutcome',async () => { throw Error('Ingest authorized pipeline snapshots only'); });
  base.handlers.set('MatchTransferDecision', async ({review},{objects})=>{
    const plans = review.objects.filter(row => row.ref.type === 'TransferLeg' && row.after?.pickupAt);
    if(plans.length !== 1) return {matched:false};
    const leg = await objects.read(plans[0].ref);
    if(leg.properties.sourceSystem !== 'synthetic') return {matched:false};
    return {matched:true,matchKey:leg.properties.eventId, name:'接驳时间复核',evidence:'synthetic',
      extraLinks:[{type:'DecisionTransfer',to:leg.ref}]};
  });
  base.handlers.set('EvaluateTransferOutcome', async ({decision,observation})=>{
    const expectedMinutes=decision.judgment.expectedMetrics?.expectedMinutes;
    if(observation.evidence !== 'synthetic' || !Number.isFinite(expectedMinutes)) throw Error('Missing synthetic timing evidence');
    return {expectedMinutes,actualMinutes:observation.actualMinutes,deltaMinutes:observation.actualMinutes-expectedMinutes};
  });
  return base;
}
