package org.iskra.direct;

public final class EngineTest {
    public static void main(String[] args) {
        for (int i = 0; i < 4; i++) {
            try (IskraJs js = new IskraJs()) {
                js.eval("function reflect(s) { return s; } function noValue() {}"
                        + "function test(a,b) { return JSON.stringify([a,b]); }"
                        + "function fail() { throw new Error('test'); }");
                String value = "\u0000Привет 🌍, \n');throw 1;//";
                if (!value.equals(js.call("reflect",value))) throw new AssertionError("UTF-8");
                if (js.call("noValue") != null) throw new AssertionError("undefined");
                if (js.call("reflect", (String)null) != null) throw new AssertionError("null");
                if (!"[\"\",null]".equals(js.call("test","",null))) throw new AssertionError("args");
                try { js.call("fail"); throw new AssertionError("Exception not thrown"); }
                catch (IllegalStateException expected) { }
                if (!"ok".equals(js.call("reflect","ok"))) throw new AssertionError("Recovery");
            }
        }
        System.out.println("QuickJS JNI tests passed");
    }
}
