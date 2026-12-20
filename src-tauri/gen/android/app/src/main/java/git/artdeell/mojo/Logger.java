package git.artdeell.mojo;

import java.io.IOException;

public final class Logger {
  public interface eventLogListener {
    void onEventLogged(String text);
  }

  static {
    System.loadLibrary("mojoexec");
    System.loadLibrary("mojort");
  }

  private Logger() {}

  public static native void begin(String logPath) throws IOException;

  public static native void appendToLog(String text);

  public static native void setLogListener(eventLogListener listener);
}
