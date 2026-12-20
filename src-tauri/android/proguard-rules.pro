# Keep attributes needed for JNI, JavaScript bridges, reflection, and readable crash traces.
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,SourceFile,LineNumberTable

# Ingot app classes invoked via JS bridge, Intents, foreground service, or native callbacks.
-keep class me.odean.ingot.RemoteIdentityKeystore** {
    *;
}

-keep class me.odean.ingot.HostBridge** {
    *;
}

-keepclassmembers class me.odean.ingot.HostBridge {
    @android.webkit.JavascriptInterface <methods>;
}

-keep class me.odean.ingot.MainActivity {
    *;
}

-keep class me.odean.ingot.ServerHostService** {
    *;
}

-keep class me.odean.ingot.JavaGameActivity** {
    *;
}

-keepclassmembers class me.odean.ingot.JavaGameActivity {
    native <methods>;
    @kotlin.jvm.JvmStatic <methods>;
}

-keep class me.odean.ingot.JavaControlSprites** { *; }
-keep class me.odean.ingot.JavaControlLayout** { *; }
-keep class me.odean.ingot.JavaControlOverlay** { *; }

# Horizon Android native Activity.
-keep class dev.horizon.android.** {
    *;
}

-keepclasseswithmembernames class dev.horizon.android.HorizonActivity {
    native <methods>;
}

# MojoLauncher / MojoExec / GLFW / AWT / JREUtils / MojoSDL JNI bindings and callbacks.
# Native libraries resolve these classes, methods, and fields by name via FindClass/GetMethodID.
-keep class git.artdeell.** {
    *;
}

-keep class git.mojo.** {
    *;
}

# Compression libraries used for one-time Android JRE extraction.
-keep class org.tukaani.xz.** { *; }
-keep class org.apache.commons.compress.** { *; }
-dontwarn org.tukaani.xz.**
-dontwarn org.apache.commons.compress.**
