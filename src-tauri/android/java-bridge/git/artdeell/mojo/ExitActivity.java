package git.artdeell.mojo;

import android.content.Context;
import me.odean.ingot.JavaGameActivity;

public final class ExitActivity {
  private ExitActivity() {}

  public static void showExitMessage(Context context, int exitCode, boolean isSignal) {
    JavaGameActivity.onNativeJvmExit(exitCode, isSignal);
  }
}
