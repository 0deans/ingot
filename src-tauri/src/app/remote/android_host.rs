use jni::objects::{JClass, JObject, JValue};
use jni::{errors::Result, JavaVM};

pub(super) fn set_demand(enabled: bool) -> Result<()> {
    let android = ndk_context::android_context();
    // SAFETY: Tao initializes both pointers before app setup and retains a global
    // application context reference for the runtime lifetime. Neither is released here.
    let vm = unsafe { JavaVM::from_raw(android.vm().cast()) }?;
    let context = unsafe { JObject::from_raw(android.context().cast()) };
    let mut env = vm.attach_current_thread()?;
    let result = env.with_local_frame(8, |env| {
        // Attached Tokio threads use the bootstrap loader, which cannot see app classes.
        let loader = env
            .call_method(&context, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?
            .l()?;
        let name = env.new_string("me.odean.ingot.ServerHostService")?;
        let service = env
            .call_method(
                loader,
                "loadClass",
                "(Ljava/lang/String;)Ljava/lang/Class;",
                &[JValue::Object(&name)],
            )?
            .l()?;
        env.call_static_method(
            JClass::from(service),
            "setRemoteHosting",
            "(Landroid/content/Context;Z)V",
            &[JValue::Object(&context), JValue::Bool(enabled.into())],
        )?;
        Ok(())
    });
    if result.is_err() && env.exception_check()? {
        env.exception_clear()?;
    }
    result
}
