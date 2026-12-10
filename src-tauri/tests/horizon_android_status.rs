#[path = "../src/app/games/android/status.rs"]
mod status;

use serde_json::json;
use status::HorizonAndroidLaunchState;

#[test]
fn reads_native_preparation_and_exit_reports() {
    for report in [
        json!({"state":"preparing","phase":"Loading","currentStep":1,"totalSteps":2,"detail":"Assets"}),
        json!({"state":"exited","exitCode":0}),
    ] {
        let status: HorizonAndroidLaunchState = serde_json::from_value(report.clone()).unwrap();
        assert_eq!(serde_json::to_value(status).unwrap(), report);
    }
}
