const {Chat,invite}=require('../../../web/protocol.js'), Mesh=require('../../../web/mesh.js');
const code=invite();
function make(side) {
 const chat=new Chat({getItem:()=>null,setItem:()=>{}});
 chat.pair(code,side);
 if(side===0)chat.compose('Встреча на набережной 🌅');
 const mesh=new Mesh(chat.store,chat,()=>{});
 mesh.refill();
 return {chat:chat.s,mesh:mesh.state};
}
require('fs').writeFileSync('data/endpoints.json',JSON.stringify([make(0),make(1)]));
