package org.iskra.direct;

import android.app.Instrumentation;
import android.content.Context;
import android.os.Bundle;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.io.File;
import java.nio.file.Files;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;
import org.json.JSONArray;

public class Exercise extends Instrumentation implements DeliveryHub.UI {
    private DeliveryHub hub;
    private volatile String status = "unknown";
    private final CountDownLatch running = new CountDownLatch(1);
    private final CountDownLatch committed = new CountDownLatch(1);
    private volatile String json;
    private Throwable problem;
    private int count;
    @Override public void event(String type, String peer, String data) {
        try {
            if ("bgStatus".equals(type)) {
                status=data;
                if (new JSONObject(status).getBoolean("running")) running.countDown();
            }
            if ("bgState".equals(type)) { json=data;committed.countDown(); }
        } catch(Throwable t){ problem=t; }
    }
    private void check(boolean value,String message) {
        if(!value)throw new AssertionError(message+" "+status);
    }
    @Override public void onCreate(Bundle args) { super.onCreate(args); start(); }
    private void main(Runnable action) throws Throwable {
        runOnMainSync(()->{try {action.run();}catch(Throwable t){problem=t;}});
        if(problem!=null)throw problem;
    }
    private void pass(String message) {
        Bundle b=new Bundle();b.putString("stream",message+"\n");sendStatus(0,b);
    }
    private Object member(Object value,String name) throws Exception {
        java.lang.reflect.Field f=value.getClass().getDeclaredField(name);
        f.setAccessible(true);
        return f.get(value);
    }
    private int port;
    private void findPort(){
        try {
            java.net.ServerSocket server=(java.net.ServerSocket)member(member(member(hub,"lan"),"session"),"server");
            if(server!=null&&!server.isClosed())port=server.getLocalPort();
        }catch(Exception e){throw new RuntimeException(e);}
    }
    private final java.security.SecureRandom rng=new java.security.SecureRandom();
    private JSONObject meet(JSONObject state,int goal) throws Exception {
        java.net.InetAddress local=null;
        for(java.net.InetAddress address: java.util.Collections.list(java.net.NetworkInterface.getByName("wlan0").getInetAddresses()))
            if(address instanceof java.net.Inet4Address)local=address;
        check(local!=null,"missing virtual Wi-Fi");
        try (IskraJs vm=new IskraJs();java.net.Socket s=new java.net.Socket(local,port)) {
            s.setSoTimeout(25000);
            java.io.BufferedReader in=new java.io.BufferedReader(new java.io.InputStreamReader(s.getInputStream(),StandardCharsets.UTF_8));
            java.io.PrintWriter out=new java.io.PrintWriter(s.getOutputStream(),true);
            for(String file:new String[]{"runtime","vendor/nacl","protocol","mesh","worker"})
                vm.eval(BackgroundEngine.get(getTargetContext()).asset(file+".js"));
            check("ready".equals(vm.call("iskraBoot",state.toString())),"endpoint boot");
            String line="";boolean requested=false;
            for(int i=0;i<80;i++){
                check(line!=null,"no frame");
                StringBuilder hex=new StringBuilder();byte[] entropy=new byte[32];rng.nextBytes(entropy);
                for(byte b:entropy) hex.append(String.format("%02x",b));
                JSONObject reply=new JSONObject(vm.call("iskraStep",i==0?"up":"data","lan:peer",line,hex.toString()));
                if(reply.has("snapshot"))state=new JSONObject(reply.getString("snapshot"));
                JSONArray frames=reply.getJSONArray("frames");
                for(int n=0;n<frames.length();n++)out.println(frames.getJSONArray(n).getString(1));
                if(goal==2&&state.getJSONObject("chat").getJSONArray("messages").getJSONObject(0).optBoolean("done"))return state;
                if(line.startsWith("M[\"get\"")) requested=true;
                if(goal!=2&&requested&&line.startsWith("M[\"next\""))return state;
                line=in.readLine();
            }
            throw new AssertionError("protocol loop");
        }
    }
    @Override public void onStart() {
        Bundle result=new Bundle();
        try {
            Context c=getTargetContext();
            check("org.iskra.direct".equals(c.getPackageName()),"package");
            check(android.os.Build.HARDWARE.startsWith("ranchu"),"requires Android emulator");
            boolean previous = BackgroundEngine.get(c).available();
            if (previous) {
                JSONObject before=new JSONObject(BackgroundEngine.get(c).snapshot());
                check(before.isNull("chat")&&before.getJSONObject("mesh").optBoolean("relay")
                    && c.getSharedPreferences("instrumentation",0).getBoolean("testRelay",false),"refusing existing data");
                count=before.getJSONObject("mesh").getJSONArray("queue").length();
                check(count>=1,"no preserved messages");
                pass("PASS previous encrypted checkpoint decrypted, queue="+count);
            } else {
                check(c.getSharedPreferences("instrumentation",0).edit().putBoolean("testRelay",true).commit(),"fixture");
            }
            main(()->{
                hub=DeliveryHub.get(c);
                hub.attach(this);
                if(!previous)hub.replace("{\"chat\":null,\"mesh\":{\"relay\":true,\"queue\":[],\"seen\":{}}}");
                hub.start();
            });
            check(running.await(25,TimeUnit.SECONDS),"No Android service");
            pass("PASS installed DeliveryService started");
            main(()->{hub.detach(this);check(!hub.owns(this),"detach");});
            pass("PASS foreground detached. Waiting for lock.");
            Thread.sleep(2500);
            check(!c.getSystemService(android.os.PowerManager.class).isInteractive(),"screen must be off");
            check(c.getSystemService(android.app.KeyguardManager.class).isKeyguardLocked(),"enable lock screen in AVD");
            main(this::findPort);
            check(port>0,"TCP server");
            JSONArray pair=new JSONArray(new String(getContext().getAssets().open("endpoints.json").readAllBytes(),StandardCharsets.UTF_8));
            JSONObject sender=meet(pair.getJSONObject(0),0);
            pass("PASS sender -> installed relay via actual local TCP");
            JSONObject recipient=meet(pair.getJSONObject(1),1);
            check(recipient.getJSONObject("chat").getJSONArray("messages").getJSONObject(0).getString("text").equals("Встреча на набережной 🌅"),"text");
            pass("PASS installed relay -> recipient, decrypted");
            meet(sender,2);
            pass("PASS returned encrypted receipt via local TCP");
            check(BackgroundEngine.get(c).dirty(),"no radio checkpoint");
            boolean screenOff=!c.getSystemService(android.os.PowerManager.class).isInteractive();
            boolean lock=c.getSystemService(android.app.KeyguardManager.class).isKeyguardLocked();
            check(screenOff && lock,"expected locked screen");
            pass("PASS radio events while detached. Screen off="+screenOff+" keyguard="+lock);
            byte[] data=Files.readAllBytes(new File(c.getNoBackupFilesDir(),"iskra-radio-2.bin").toPath());
            check(!new String(data,StandardCharsets.ISO_8859_1).contains(pair.getJSONObject(0).getJSONObject("mesh").getJSONArray("queue").getJSONObject(0).getString("wire")),"bare checkpoint");
            main(()->hub.attach(this));
            check(committed.await(8,TimeUnit.SECONDS),"checkpoint callback missing");
            JSONArray q=new JSONObject(json).getJSONObject("mesh").getJSONArray("queue");
            check(q.length()==count+2&&q.getJSONObject(count).getString("wire").equals(pair.getJSONObject(0).getJSONObject("mesh").getJSONArray("queue").getJSONObject(0).getString("wire")),"wrong relay queue");
            main(()->{hub.acknowledge();hub.detach(this);});
            check(!BackgroundEngine.get(c).dirty(),"checkpoint not acknowledged");
            pass("PASS encrypted queue, reattach, ack, detach");
            result.putString("stream","PASS full service integration, real local TCP, two in-process endpoints. screenOff="+screenOff+" keyguard="+lock+"\n");
            finish(-1,result);
        } catch(Throwable error) {
            result.putString("stream","FAIL "+android.util.Log.getStackTraceString(error)+"\n");
            finish(0,result);
        }
    }
}
