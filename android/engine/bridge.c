#include <jni.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "quickjs.h"

#define JNI_NAME(op) Java_org_iskra_direct_IskraJs_##op
#define CONTEXT(h) ((JSContext *)(intptr_t)(h))

static void fail(JNIEnv *env, const char *description) {
    if ((*env)->ExceptionCheck(env)) return;
    jclass cls = (*env)->FindClass(env, "java/lang/IllegalStateException");
    if (cls) (*env)->ThrowNew(env, cls, description);
}

/* Never propagate exception text containing message data or pair secrets. */
static void js_error(JNIEnv *env, JSContext *ctx, const char *description) {
    JS_FreeValue(ctx, JS_GetException(ctx));
    fail(env, description);
}

JNIEXPORT jlong JNICALL JNI_NAME(createNative)(JNIEnv *env, jclass cls) {
    (void)env; (void)cls;
    JSRuntime *rt = JS_NewRuntime();
    if (!rt) return 0;
    JS_SetMemoryLimit(rt, 96u * 1024 * 1024);
    JS_SetMaxStackSize(rt, 384u * 1024);
    JSContext *ctx = JS_NewContext(rt);
    if (!ctx) { JS_FreeRuntime(rt); return 0; }
    return (jlong)(intptr_t)ctx;
}

JNIEXPORT void JNICALL JNI_NAME(destroyNative)(JNIEnv *env, jclass cls, jlong handle) {
    (void)env; (void)cls;
    JSContext *ctx = CONTEXT(handle);
    if (!ctx) return;
    JSRuntime *rt = JS_GetRuntime(ctx);
    JS_UpdateStackTop(rt);
    JS_FreeContext(ctx);
    JS_FreeRuntime(rt);
}

JNIEXPORT void JNICALL JNI_NAME(evalNative)(JNIEnv *env, jclass cls, jlong handle, jbyteArray script) {
    (void)cls;
    JSContext *ctx = CONTEXT(handle);
    JS_UpdateStackTop(JS_GetRuntime(ctx));
    jsize n = (*env)->GetArrayLength(env, script);
    char *utf8 = malloc((size_t)n + 1);  /* JS_Eval requires a final NUL */
    if (!utf8) { fail(env, "QuickJS source allocation failed"); return; }
    (*env)->GetByteArrayRegion(env, script, 0, n, (jbyte *)utf8);
    if ((*env)->ExceptionCheck(env)) { free(utf8); return; }
    utf8[n] = 0;
    JSValue result = JS_Eval(ctx, utf8, (size_t)n, "<packaged>", JS_EVAL_TYPE_GLOBAL);
    free(utf8);
    if (JS_IsException(result)) js_error(env, ctx, "QuickJS script load failed");
    JS_FreeValue(ctx, result);
}

JNIEXPORT jbyteArray JNICALL JNI_NAME(callNative)(JNIEnv *env, jclass cls, jlong handle,
                                                 jstring name, jobjectArray args) {
    (void)cls;
    JSContext *ctx = CONTEXT(handle);
    JS_UpdateStackTop(JS_GetRuntime(ctx));
    jsize argc = (*env)->GetArrayLength(env, args);
    if (argc > 16) { fail(env, "Too many arguments"); return NULL; }
    /* Only the Java-validated ASCII function identifier uses modified UTF-8. */
    const char *id = (*env)->GetStringUTFChars(env, name, NULL);
    if (!id) return NULL;
    JSValue global = JS_GetGlobalObject(ctx);
    JSValue fn = JS_GetPropertyStr(ctx, global, id);
    (*env)->ReleaseStringUTFChars(env, name, id);

    JSValue argv[16], result = JS_UNDEFINED;
    int count = 0;
    jbyteArray out = NULL;
    if (JS_IsException(fn)) { js_error(env, ctx, "Cannot load function"); goto done; }
    if (!JS_IsFunction(ctx, fn)) { fail(env, "Missing QuickJS function"); goto done; }

    for (jsize i = 0; i < argc; i++) {
        jbyteArray bytes = (jbyteArray)(*env)->GetObjectArrayElement(env, args, i);
        if ((*env)->ExceptionCheck(env)) goto done;
        if (!bytes) { argv[count++] = JS_NULL; continue; }
        jsize n = (*env)->GetArrayLength(env, bytes);
        if (!n) argv[count] = JS_NewStringLen(ctx, "", 0);
        else {
            jbyte *p = (*env)->GetByteArrayElements(env, bytes, NULL);
            if (!p) goto done;
            argv[count] = JS_NewStringLen(ctx, (const char *)p, (size_t)n);
            (*env)->ReleaseByteArrayElements(env, bytes, p, JNI_ABORT);
        }
        (*env)->DeleteLocalRef(env, bytes);
        if (JS_IsException(argv[count])) { js_error(env, ctx, "Cannot load argument"); goto done; }
        count++;
    }
    result = JS_Call(ctx, fn, global, argc, argv);
    if (JS_IsException(result)) { js_error(env, ctx, "QuickJS invocation failed"); goto done; }
    if (!JS_IsNull(result) && !JS_IsUndefined(result)) {
        size_t length;
        const char *s = JS_ToCStringLen(ctx, &length, result);
        if (!s) { js_error(env, ctx, "Cannot convert QuickJS result"); goto done; }
        if (length > INT32_MAX) fail(env, "Oversize QuickJS result");
        else {
            out = (*env)->NewByteArray(env, (jsize)length);
            if (out && length) (*env)->SetByteArrayRegion(env, out, 0, (jsize)length, (const jbyte *)s);
        }
        JS_FreeCString(ctx, s);
    }

done:
    for (int i = 0; i < count; i++) JS_FreeValue(ctx, argv[i]);
    JS_FreeValue(ctx, result);
    JS_FreeValue(ctx, fn);
    JS_FreeValue(ctx, global);
    return out;
}
