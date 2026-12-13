package org.iskra.direct;

import java.nio.charset.StandardCharsets;

/**
 * An isolated runtime for trusted packaged scripts. Arguments are always
 * passed as values. No host functions, file access or socket API are exposed.
 */
public final class IskraJs implements AutoCloseable {
    static { System.loadLibrary("iskrajs"); }

    private long handle;
    private static native long createNative();
    private static native void destroyNative(long handle);
    private static native void evalNative(long handle, byte[] trustedSource);
    private static native byte[] callNative(long handle, String function, byte[][] args);

    public IskraJs() {
        handle = createNative();
        if (handle == 0) throw new IllegalStateException("QuickJS unavailable");
    }

    private long handle() {
        if (handle == 0) throw new IllegalStateException("QuickJS already closed");
        return handle;
    }

    /** Only for bundled source files. Never pass received frames here. */
    public synchronized void eval(String trustedPackagedScript) {
        evalNative(handle(), trustedPackagedScript.getBytes(StandardCharsets.UTF_8));
    }

    /** Supports UTF-8, embedded NUL, and null arguments or result. */
    public synchronized String call(String functionName, String... args) {
        if (functionName == null || !functionName.matches("[a-zA-Z_$][a-zA-Z0-9_$]*"))
            throw new IllegalArgumentException("Invalid function name");
        if (args == null) throw new IllegalArgumentException("Missing argument list");
        byte[][] values = new byte[args.length][];
        for (int i = 0; i < args.length; i++) {
            if (args[i] != null) values[i] = args[i].getBytes(StandardCharsets.UTF_8);
        }
        byte[] result = callNative(handle(), functionName, values);
        return result == null ? null : new String(result, StandardCharsets.UTF_8);
    }

    @Override public synchronized void close() {
        long value = handle;
        handle = 0;
        if (value != 0) destroyNative(value);
    }
}
