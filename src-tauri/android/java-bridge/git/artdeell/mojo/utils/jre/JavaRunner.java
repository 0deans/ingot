package git.artdeell.mojo.utils.jre;

import android.content.Context;

public final class JavaRunner {
  static {
    System.loadLibrary("mojoexec");
    System.loadLibrary("mojort");
  }

  private JavaRunner() {}

  public static native void nativeSetupExit(Context context);

  public static native long nativeTransferArguments(String[] args);

  public static native boolean nativeLoadJVM(
      String vmPath,
      long javaArgsPtr,
      String mainClass,
      long appArgsPtr,
      boolean hasJavaAgents
  ) throws VMLoadException;
}
