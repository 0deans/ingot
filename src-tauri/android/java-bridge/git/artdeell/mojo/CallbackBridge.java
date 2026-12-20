package git.artdeell.mojo;

import me.odean.ingot.JavaGameActivity;

public final class CallbackBridge {
  static {
    System.loadLibrary("mojoexec");
    System.loadLibrary("mojort");
    minibridgeInit();
  }

  private CallbackBridge() {}

  public static void openLink(String link) {
    JavaGameActivity.onNativeOpenLink(link);
  }

  public static native void minibridgeInit();
}
