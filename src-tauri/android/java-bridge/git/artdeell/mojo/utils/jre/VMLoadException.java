package git.artdeell.mojo.utils.jre;

public final class VMLoadException extends Exception {
  private final int loadStage;
  private final int errorCode;

  public VMLoadException(String message, int loadStage, int errorCode) {
    super(message);
    this.loadStage = loadStage;
    this.errorCode = errorCode;
  }

  public int getLoadStage() {
    return loadStage;
  }

  public int getErrorCode() {
    return errorCode;
  }

  @Override
  public String getMessage() {
    return super.getMessage() + " (stage=" + loadStage + ", code=" + errorCode + ")";
  }
}
