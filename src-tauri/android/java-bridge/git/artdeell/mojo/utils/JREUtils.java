package git.artdeell.mojo.utils;

public final class JREUtils {
  static {
    System.loadLibrary("mojoexec");
    System.loadLibrary("mojort");
  }

  private JREUtils() {}

  public static native void setLdLibraryPath(String ldLibraryPath);

  public static native int chdir(String path);

  public static native void setLibraryOverrides(String basePath, String libs);
}
