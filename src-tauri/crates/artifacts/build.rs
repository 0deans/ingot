fn main() {
    // Pass CURSEFORGE_API_KEY from the repo's .env for option_env! inside ingot-artifacts.
    println!("cargo:rerun-if-changed=../../../.env");
    println!("cargo:rerun-if-env-changed=CURSEFORGE_API_KEY");
    if let Ok(vars) = dotenvy::from_path_iter("../../../.env") {
        for (key, value) in vars.flatten() {
            if key == "CURSEFORGE_API_KEY" {
                println!("cargo:rustc-env={key}={value}");
            }
        }
    }
}
