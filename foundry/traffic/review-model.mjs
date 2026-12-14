// Serialized into the installation. No external calls or task edits.
export function registerReviewGuards(handlers) {
  const fresh = ({observedAt, expiresAt}) => {
    const observed = Date.parse(observedAt), end = Date.parse(expiresAt), now = Date.now();
    return end - observed === 180000 && observed <= now && now < end;
  };
  const eventExists = async (event, objects) => event.type === 'Event'
    && (await objects.read(event)).ref.id === event.id;
  const reviewState = async ({review, event, expectedRevision}, objects) => {
    if (review.type !== 'TrafficReview' || !await eventExists(event, objects)) return null;
    const row = await objects.read(review);
    return row.revision === expectedRevision && row.properties.eventId === event.id ? row.properties : null;
  };
  handlers.set('CanOpenTrafficReview', async (args, {objects}) =>
    !objects.model.scenario && await eventExists(args.event, objects) && fresh(args));
  for (const [name, state] of [['CanAcknowledgeTrafficReview','pending'], ['CanCloseTrafficReview','acknowledged']]) {
    handlers.set(name, async (args, {objects}) =>
      !objects.model.scenario && (await reviewState(args, objects))?.state === state);
  }
  handlers.set('CanProposeTrafficOption', async (args, {objects}) => {
    // Merge replays use a Scenario view but check the live submission criteria.
    if (!args.scenarioWrite || !objects.model.scenario) return false;
    const review = await reviewState(args, objects);
    if (!review || !['pending','acknowledged'].includes(review.state)) return false;
    if (args.strategy === 'check_route') return args.membershipId === '' && fresh(review);
    if (args.strategy !== 'check_staff' || !args.membershipId.trim()) return false;
    const {properties:member} = await objects.read({type:'EventMembership',id:args.membershipId});
    return member.eventId === args.event.id && member.suspended === false &&
      ['staff','driver','greeter'].includes(member.role) && fresh(review);
  });
}

const text = {type:'string', minLength:1};
const id = {type:'string', pattern:'^[0-9a-f]{64}$'};
const date = {type:'string', format:'date-time'};
const membershipId = {type:'string', maxLength:512};
const choices = ['check_route', 'check_staff'];
const record = properties => ({type:'object', properties, additionalProperties:false, required:Object.keys(properties)});
const ref = record({type:text, id:text});
const prop = (description,schema,required=true) => ({description,schema,required});
const param = parameter => ({parameter});
const literal = value => ({literal:value});
const processType = 'TrafficReviewStateLog';

export function addReview(doc) {
  doc.objectTypes.push({
    apiName:'TrafficReview', displayName:'Traffic delay review', primaryKey:'id', titleProperty:'id',
    description:'Dispatch review of an ETA alert, without provider data or coordinates.',
    interfaces:{}, properties:{
      id:prop('Opaque review key',id), eventId:prop('Event scope',text),
      state:prop('Review status',{type:'string',enum:['pending','acknowledged','closed']}),
      observedAt:prop('Evidence timestamp',date), expiresAt:prop('Evidence expiry',date),
      strategy:prop('Scenario-only strategy',{type:'string',enum:['',...choices]},false),
      membershipId:prop('Scenario-only support candidate',membershipId,false),
    },
  });
  // Reuse the installed ProcessLog contract, including its exact interface property mappings.
  const template = doc.objectTypes.find(t=>t.apiName==='TransferLegDispatchStateLog');
  doc.objectTypes.push({
    apiName:processType,displayName:'Traffic review process log',primaryKey:'id',titleProperty:'name',
    description:'Committed review transitions only.',
    typeClasses:[{kind:'machinery-log',name:'TrafficReview'},{kind:'machinery-property',name:'state'}],
    properties:structuredClone(template.properties),interfaces:structuredClone(template.interfaces),
    machinery:{
      states:[{name:'pending'},{name:'acknowledged'},{name:'closed',terminal:true}],
      transitions:[
        {from:null,to:'pending',action:'OpenTrafficReview'},
        {from:'pending',to:'acknowledged',action:'AcknowledgeTrafficReview',execution:{subject:'review'}},
        {from:'acknowledged',to:'closed',action:'CloseTrafficReview',execution:{subject:'review'}},
      ],
    },
  });
  doc.linkTypes.push({
    apiName:processType+'Process',description:'Review state changes',
    from:{type:processType,name:'process',cardinality:'one'},
    to:{type:'TrafficReview',name:'stateLogs',cardinality:'many'},
  });
  function action(name,description,fields,changes) {
    const proposal = name === 'ProposeTrafficOption';
    const create = name === 'OpenTrafficReview';
    const guard = 'Can'+name;
    const args = Object.fromEntries(Object.keys(fields).map(k=>[k,param(k)]));
    doc.functionTypes.push({apiName:guard,description,parameters:record(proposal ?
      {...fields,scenarioWrite:{type:'boolean'}} : fields),returns:{type:'boolean'}});
    const criteria = {function:guard,arguments:args,message:'Invalid review scope, state, revision or evidence.'};
    const key = create ? param('id') : {parameter:'review',path:['id']};
    doc.actionTypes.push({
      apiName:name, description, parameters:record(fields),
      objectParameters:create ? {event:'Event'} : {event:'Event',review:'TrafficReview'},
      submissionCriteria:proposal ? ['scenario','live'].map(executionContext=>({
        ...criteria,executionContext,arguments:{...args,scenarioWrite:literal(executionContext==='scenario')},
      })) : [criteria],
      rules:[create ? {op:'createObject',object:{type:'TrafficReview',id:key},properties:changes} :
        {op:'editObject',object:param('review'),expectedRevision:param('expectedRevision'),properties:changes}],
      result:{type:'TrafficReview',id:key},
    });
  }
  action('OpenTrafficReview','Open a short-lived traffic evidence review',
    {id,event:ref,observedAt:date,expiresAt:date},
    {id:param('id'),eventId:{parameter:'event',path:['id']},state:literal('pending'),
      observedAt:param('observedAt'),expiresAt:param('expiresAt'),strategy:literal(''),membershipId:literal('')});
  const edit = {review:ref,expectedRevision:{type:'integer',minimum:1},event:ref};
  action('AcknowledgeTrafficReview','Acknowledge a pending review',edit,{state:literal('acknowledged')});
  action('CloseTrafficReview','Close an acknowledged review',edit,{state:literal('closed')});
  action('ProposeTrafficOption','Compare a route or staff check in an isolated Scenario',
    {...edit,strategy:{type:'string',enum:choices},membershipId},
    {strategy:param('strategy'),membershipId:param('membershipId')});
}

// Register only a notification to the authenticated owner's native inbox.
export async function setup(automation, actor, model) {
  const name='接驳延误待复核';
  const find = async () => {
    let cursor;
    do {
      const page = await automation.processBindings(actor,model,{type:processType,cursor});
      const existing = page.items.find(item=>item.name===name);
      if (existing) {
        if (!existing.enabled || existing.error || !existing.effect?.notify || existing.process.to!=='pending')
          throw Error('Existing traffic rule is incompatible or disabled');
        return existing;
      }
      cursor=page.cursor;
    } while (cursor);
  };
  const rule = await find();
  if (rule) return rule;
  await automation.rule(actor,model,{name,process:{type:processType,to:'pending'},enabled:true,
    notify:{message:'接驳延误待复核，请查看路况和现场人员安排。'}});
  const created=await find();
  if(!created) throw Error('Traffic rule was not published');
  return created;
}
