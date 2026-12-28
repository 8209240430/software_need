const $ = id => document.getElementById(id)
const steps = {ingest:'导入',index:'治理建库',retrieve:'检索',extract:'抽取',analyze:'澄清',plan:'排序',review:'审核',verify:'验证'}
const labels = {ready:'待执行',running:'运行中',needs_answer:'等待澄清',needs_review:'等待审核',needs_evidence:'补充证据',failed:'执行失败',complete:'已完成'}
const pretty = x => JSON.stringify(x,null,2)
let config, task, logs=[], busy=false, timer
async function api(path, data) {
  const form = data instanceof FormData
  const response = await fetch('/api/v1/'+path, data===undefined ? {} : {
    method:'POST', headers:form?{}:{'Content-Type':'application/json'}, body:form?data:JSON.stringify(data)
  })
  const out = await response.json()
  if(!response.ok) throw Error([out.message,out.field,out.request_id].filter(Boolean).join(' · '))
  return out
}
async function guard(fn, target=$('error')){
  if(busy)return
  busy=true
  target.textContent=''
  try{await fn()}catch(e){target.textContent=e.message}finally{busy=false}
}
function add(parent, tag, text){
  const node=document.createElement(tag)
  node.textContent=text
  parent.append(node)
  return node
}
function action(label, fn, primary=false){
  const btn=add($('actions'),'button',label)
  if(primary)btn.className='primary'
  btn.onclick=()=>guard(fn)
}
function render(){
  const s=task.state
  $('title').textContent=task.input.title
  $('question').textContent=task.input.question
  $('meta').textContent=s.task_id+'　/　修订 '+s.revision+'　/　'+labels[s.status]+(s.version?' · '+s.version:'')
  $('snapshot').textContent=pretty(task)
  $('pending').textContent=s.pending || (s.next_step?'下一步 · '+steps[s.next_step]:'流程结束，请核对测试结果')
  for(const id of ['steps','actions','events'])$(id).replaceChildren()
  const send=async(action,extra={})=>{
    await api('tasks/'+s.task_id+'/commands',{revision:s.revision,action,...extra})
    await refresh(s.task_id)
  }
  Object.entries(steps).forEach(([key,name],i)=>{
    const btn=add($('steps'),'button','0'+(i+1)+' '+name)
    if(s.next_step===key)btn.className='current'
    btn.disabled=s.status!=='ready'||s.next_step!==key
    btn.onclick=()=>guard(()=>send('step',{step:key}))
  })
  if(s.status==='ready'){
    action('一键运行',()=>send('run'),true)
    if(config.demo)action('模拟一次失败',()=>send('fail_demo'))
  }
  if(s.status==='failed')action('重试',()=>send('retry'),true)
  if(s.status==='needs_evidence')action('补充材料',()=>{
    const raw=prompt('填写 Source JSON',pretty(config.sample.sources[0]))
    if(raw)return send('supplement',{source:JSON.parse(raw)})
  })
  if(s.status==='needs_answer')action('提交澄清',()=>{
    const text=prompt(s.pending)
    if(text?.trim())return send('answer',{issue_id:s.issue_id,text})
  },true)
  if(s.status==='needs_review'){
    for(const a of ['approve','reject'])action(a==='approve'?'批准':'退回',()=>{
      const reviewer=prompt('审核人')
      if(!reviewer?.trim())return
      if(a==='approve')return send(a,{reviewer})
      const text=prompt('退回原因')
      if(text?.trim())return send(a,{reviewer,text})
    },a==='approve')
  }
  const results=$('results')
  results.replaceChildren()
  for(const [key,name] of Object.entries(steps)){
    const items=logs.filter(log=>log.step===key)
    const d=add(results,'details','')
    add(d,'summary',name+' · '+(items.length?items.length+' 条记录':'暂无记录'))
    for(const item of items)add(d,'pre',pretty(item.output))
  }
  for(const log of [...logs].reverse()){
    const d=add($('events'),'details','')
    add(d,'summary',[new Date(log.at).toLocaleTimeString(),steps[log.step],log.tool,log.status,log.elapsed_ms+' ms'].join(' · '))
    add(d,'pre',pretty(log))
  }
  if(!logs.length)add($('events'),'p','执行步骤后，可展开查看脱敏请求和响应。')
  clearTimeout(timer)
  if(s.status==='running')timer=setTimeout(()=>guard(()=>refresh(s.task_id)),2000)
  window.dispatchEvent(new CustomEvent('reqmind:task',{detail:structuredClone(task)}))
}
async function refresh(id){
  const list=await api('tasks')
  $('recent').replaceChildren()
  for(const row of list)$('recent').add(new Option(row.title+' · '+row.task_id.slice(0,8),row.task_id))
  if(!list.length)return
  if(!list.some(x=>x.task_id===id))id=list[0].task_id
  $('recent').value=id
  localStorage.setItem('reqmind',id)
  task=await api('tasks/'+id)
  logs=await api('tasks/'+id+'/events')
  render()
}
$('refresh').onclick=$('recent').onchange=()=>guard(()=>refresh($('recent').value))
$('new').onclick=()=>$('create').showModal()
$('sandbox').onclick=()=>$('sheet').showModal()
document.querySelectorAll('.close').forEach(b=>b.onclick=()=>b.closest('dialog').close())
for(const id of ['taskForm','submission']){
  const form=$(id), output=form.querySelector('output')
  form.onsubmit=e=>{
    e.preventDefault()
    guard(async()=>{
      const data=Object.fromEntries(new FormData(form))
      if(id==='submission'){
        data.row=Number(data.row)
        data.authorized=!!data.authorized
        const receipt=await api('sandbox/submissions',data)
        output.textContent=(receipt.duplicate?'重复提交，原回执 ':'已接收 ')+receipt.receipt_id
        return
      }
      data.sources=JSON.parse(data.sources)
      if(data.file.size){
        const upload=new FormData()
        upload.append('file',data.file)
        data.sources[0].file_id=(await api('files',upload)).file_id
      }
      delete data.file
      const created=await api('tasks',data)
      $('create').close()
      form.elements.file.value=''
      await refresh(created.state.task_id)
    },output)
  }
}
$('export').onclick=()=>{
  if(!task)return
  const link=document.createElement('a')
  link.href=URL.createObjectURL(new Blob([pretty(logs)],{type:'application/json'}))
  link.download=task.state.task_id+'.json'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),1000)
}
guard(async()=>{
  config=await api('platform')
  $('mode').textContent=config.demo?'模拟联调 · mock':'正式接口'
  for(const name of config.modules){
    try{await import('/ui/modules/'+name+'/entry.js')}
    catch{ $('error').textContent='界面模块加载失败 · '+name }
  }
  const fields=$('taskForm').elements
  for(const key of ['title','question'])fields[key].value=config.sample[key]
  fields.sources.value=pretty(config.sample.sources)
  await refresh(localStorage.getItem('reqmind'))
})
