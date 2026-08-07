self.addEventListener("install",()=>self.skipWaiting());
self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));

const basePath=new URL(self.registration.scope).pathname.replace(/\/$/,"");
const publicPath=path=>path.startsWith(`${basePath}/`)?path:`${basePath}${path.startsWith("/")?path:`/${path}`}`;

self.addEventListener("push",event=>{
  let data={title:"投轨提醒",body:"你有一项投资计划需要处理。",url:"/notifications",tag:"investrace-notification"};
  try{data={...data,...event.data.json()};}catch{}
  event.waitUntil(Promise.all([
    self.registration.showNotification(data.title,{body:data.body,icon:publicPath("/icon-192.png"),badge:publicPath("/icon-192.png"),tag:data.tag,data:{url:publicPath(data.url)},requireInteraction:true}),
    self.clients.matchAll({type:"window",includeUncontrolled:true}).then(windows=>Promise.all(windows.map(client=>client.postMessage({type:"INVESTRACE_PUSH_RECEIVED",title:data.title})))),
  ]));
});

self.addEventListener("notificationclick",event=>{
  event.notification.close();
  const target=new URL(event.notification.data?.url||publicPath("/notifications"),self.location.origin).href;
  event.waitUntil(clients.matchAll({type:"window",includeUncontrolled:true}).then(windows=>{
    const existing=windows.find(client=>client.url===target);
    if(existing)return existing.focus();
    return clients.openWindow(target);
  }));
});
