package git.artdeell.mojo.awt;

public final class AWTBridge {
  private AWTBridge() {}

  public static void queryClipboardString() {}

  public static void putClipboardString(String value) {}

  public static void openLink(String link) {}

  public static void notifyWindowOpened() {}

  public static native void nativeClipboardReceived(String clipboardData, String clipboardMime);
}
