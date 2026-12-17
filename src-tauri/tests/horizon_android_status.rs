#[path = "../src/app/games/android/status.rs"]
mod status;

use serde_json::json;
use status::HorizonAndroidLaunchState;

#[test]
fn reads_native_preparation_and_exit_reports() {
    for report in [
        json!({"state":"preparing","phase":"Loading","currentStep":1,"totalSteps":2,"detail":"Assets"}),
        json!({"state":"preparing","pid":24530,"phase":"Downloading","currentStep":512,"totalSteps":1024,"detail":"0.5 / 1.0 MiB"}),
        json!({"state":"running","pid":24530}),
        json!({"state":"failed","message":"Network is unreachable"}),
        json!({"state":"exited","exitCode":0}),
    ] {
        let status: HorizonAndroidLaunchState = serde_json::from_value(report.clone()).unwrap();
        assert_eq!(serde_json::to_value(status).unwrap(), report);
    }
}
