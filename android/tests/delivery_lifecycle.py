"""Run the production DeliveryHub and boot decision code on the JVM.
Android services, power, storage and radio hardware are deterministic fakes.
Requires Python 3 and JDK 17+; no emulator or hardware required.
"""
from pathlib import Path
import tempfile
import subprocess

sources = Path(__file__).resolve().parents[1] / 'src/org/iskra/direct'
fixtures = {
    'android.Manifest': '''
public class Manifest { public static class permission {
    public static final String BLUETOOTH_SCAN="scan", BLUETOOTH_ADVERTISE="adv",
        BLUETOOTH_CONNECT="connect", ACCESS_FINE_LOCATION="fine";
}}''',
    'android.content.pm.PackageManager': '''
public class PackageManager {
    public static final int PERMISSION_GRANTED=0;
    public static final String FEATURE_BLUETOOTH_LE="ble";
    public boolean hasSystemFeature(String name){return true;}
}''',
    'android.content.Context': '''
import android.content.pm.PackageManager;
public class Context {
    public static final int MODE_PRIVATE=0;
    public final SharedPreferences prefs=new SharedPreferences();
    public boolean grant=true, denied=false;
    public int starts;
    public Context getApplicationContext(){return this;}
    public PackageManager getPackageManager(){return new PackageManager();}
    public int checkSelfPermission(String p){return grant?0:-1;}
    public SharedPreferences getSharedPreferences(String name, int mode){return prefs;}
    public void startForegroundService(Intent intent){
        if (denied) throw new IllegalStateException();
        starts++;
    }
    public <T> T getSystemService(Class<T> type){
        try{return type.getConstructor().newInstance();}catch(Exception e){throw new AssertionError(e);}
    }
}''',
    'android.content.SharedPreferences': '''
import java.util.*;
public class SharedPreferences {
    private final Map<String,Boolean> prefs=new HashMap<>();
    public boolean getBoolean(String k,boolean fallback){return prefs.getOrDefault(k,fallback);}
    public SharedPreferences edit(){return this;}
    public SharedPreferences putBoolean(String k,boolean b){prefs.put(k,b);return this;}
    public void apply(){}
}''',
    'android.content.Intent': '''
public class Intent {
    public static final String ACTION_BOOT_COMPLETED="boot",ACTION_MY_PACKAGE_REPLACED="update";
    private String action;
    public Intent(Context c,Class<?> k){}
    public Intent(String action){this.action=action;}
    public String getAction(){return action;}
}''',
    'android.content.BroadcastReceiver': '''
public abstract class BroadcastReceiver { public abstract void onReceive(Context c,Intent i); }''',
    'android.os.Build': '''
public class Build { public static class VERSION { public static final int SDK_INT=35; } }''',
    'android.os.Looper': '''
public class Looper { public static Looper getMainLooper(){return null;} }''',
    'android.os.Handler': '''
public class Handler {
    public static Runnable pending;
    public Handler(Looper l){}
    public void postDelayed(Runnable r, long delay){pending=r;}
    public void removeCallbacks(Runnable r){if(pending==r)pending=null;}
}''',
    'android.os.PowerManager': '''
public class PowerManager {
    public static final int PARTIAL_WAKE_LOCK=1;
    public static class WakeLock {
        public void setReferenceCounted(boolean b){}
        public void acquire(long delay){assert delay>0&&delay<=15000;}
        public boolean isHeld(){return true;}
        public void release(){}
    }
    public WakeLock newWakeLock(int type,String tag){return new WakeLock();}
}''',
    'android.os.SystemClock': '''
public class SystemClock {public static long elapsedRealtime(){return 10000;}}''',
    'org.json.JSONException': '''
public class JSONException extends Exception {}''',
    'org.json.JSONObject': '''
public class JSONObject {
    public String info="";
    public JSONObject put(String k,Object v)throws JSONException{info+=k+"="+v+" ";return this;}
    public String toString(){return info;}
}''',
    'org.iskra.direct.Exercise': '''
import java.util.*;
import android.content.*;
import android.os.Handler;
class DeliveryService {
    static boolean notificationsVisible(Context c){return false;}
    boolean stopped;
    void finish(){stopped=true;}
}
class BleLink {
    interface Listener {
        void up(String peer); void down(String peer); void data(String peer,String data); void status(String msg);
    }
    static boolean active;
    BleLink(Context c,Listener listener){}
    void start(){active=true;}
    void stop(){active=false;}
    void send(String peer,String data){}
}
class LanLink {
    interface Listener extends BleLink.Listener {}
    static boolean active;
    LanLink(Context c,Listener listener){}
    void start(){active=true;}
    void stop(){active=false;}
    void send(String peer,String data){}
}
class BackgroundEngine {
    interface Sender { void send(String p,String d); }
    static BackgroundEngine engine = new BackgroundEngine();
    static BackgroundEngine get(Context c){return engine;}
    boolean active,dirty,broken;
    int ticked,opened;
    String state;
    boolean available(){if(broken) throw new IllegalStateException();return state!=null;}
    void replace(String data){assert !active&&!dirty; state=data;}
    void clear(){state=null;dirty=false;}
    void ack(){assert dirty;dirty=false;}
    boolean dirty(){return dirty;}
    String snapshot(){return state;}
    void begin(Sender s){assert !active;active=true;}
    void end(){assert active;active=false;}
    void up(String peer){assert active;opened++;}
    void down(String peer){assert active;}
    void data(String peer,String data){assert active;state=data;dirty=true;}
    void tick(){assert active;ticked++;}
}
public class Exercise {
    static class View implements DeliveryHub.UI {
        final List<String> events=new ArrayList<>();
        String status="";
        public void event(String type, String peer, String data) {
            if(type.equals("bgStatus"))status=data;
            events.add(type+":"+data);
        }
    }
    public static void main(String[] args) {
        Context c=new Context();
        DeliveryBoot boot=new DeliveryBoot();
        boot.onReceive(c,new Intent(Intent.ACTION_BOOT_COMPLETED));
        assert c.starts==0;
        DeliveryHub h=DeliveryHub.get(c);
        BackgroundEngine engine=BackgroundEngine.engine;
        View first=new View();
        h.attach(first);
        h.replace("first");
        h.start();
        assert c.starts==1 && BleLink.active && LanLink.active;
        DeliveryService s=new DeliveryService();
        assert h.register(s) && first.status.contains("running=true");
        h.up("ble:x");
        h.data("ble:x","visible");
        assert first.events.contains("data:visible") && !engine.active;
        // Screen lock, followed by task swipe. There is only one native radio owner.
        h.detach(first); h.detach(first);
        assert engine.active && engine.opened==1 && BleLink.active && LanLink.active;
        int previous=first.events.size();
        h.data("ble:x","locked"); h.replace("late write");
        assert engine.dirty() && engine.state.equals("locked") && previous==first.events.size();
        Handler.pending.run();
        assert engine.ticked==1;
        View second=new View();
        h.attach(second);
        assert !engine.active && Handler.pending==null;
        assert second.events.get(0).equals("bgState:locked") && !second.events.contains("up:null");
        h.replace("stale");
        assert engine.state.equals("locked");
        // UI dies before ack: the checkpoint must be offered again on reopening.
        h.detach(second);
        View third=new View();
        h.attach(third);
        assert third.events.get(0).equals("bgState:locked");
        h.acknowledge();
        assert !engine.dirty() && third.events.contains("up:null");
        h.replace("committed");
        assert engine.state.equals("committed");
        // Turning off background still permits visible use.
        h.background(false);
        assert s.stopped && BleLink.active && LanLink.active && !DeliveryHub.requested(c);
        h.detach(third);
        assert !BleLink.active && !LanLink.active && !engine.active;
        h.attach(third);
        c.denied=true;
        h.background(true);
        assert LanLink.active && third.status.contains("running=false");
        c.denied=false;
        h.update(true);
        assert c.starts==2;
        c.grant=false;
        s=new DeliveryService();
        assert h.register(s) && !BleLink.active && LanLink.active;
        h.detach(third);
        assert engine.active;
        boot.onReceive(c,new Intent(Intent.ACTION_BOOT_COMPLETED));
        assert c.starts==3;
        // Notification Stop persists even without an Activity. No restart from boot.
        h.stop();
        assert !engine.active && !LanLink.active && s.stopped && !DeliveryHub.requested(c);
        boot.onReceive(c,new Intent(Intent.ACTION_MY_PACKAGE_REPLACED));
        assert c.starts==3;
        h.attach(first);
        assert first.status.contains("stopped=true");
        engine.broken=true;
        h.start();
        assert LanLink.active && c.starts==3 && !h.register(new DeliveryService());
        h.clear();
        assert engine.state==null && !DeliveryHub.requested(c);
        System.out.println("DeliveryHub lifecycle checks passed.");
    }
}''',
}

with tempfile.TemporaryDirectory() as test:
    files = [str(sources / name) for name in ['DeliveryHub.java', 'DeliveryBoot.java']]
    for name, body in fixtures.items():
        path = Path(test) / (name.replace('.', '/') + '.java')
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text('package ' + name.rsplit('.', 1)[0] + ';\n' + body)
        files.append(str(path))
    subprocess.run(['java','-m','jdk.compiler/com.sun.tools.javac.Main','-encoding','UTF-8',
                    '-d',test,*files],check=True)
    subprocess.run(['java','-ea','-cp',test,'org.iskra.direct.Exercise'], check=True)
