use super::*;

#[test]
fn snap_lands_on_a_step() {
    assert_eq!(snap(1.0), 1.0);
    assert_eq!(snap(1.12), 1.1);
    assert_eq!(snap(1.3), 1.25);
    assert_eq!(snap(9.0), 1.5);
    assert_eq!(snap(0.2), 1.0);
    assert_eq!(snap(f64::NAN), 1.0);
    assert_eq!(snap(f64::INFINITY), 1.0);
}

#[test]
fn traffic_lights_stay_centred_on_the_bar() {
    // 100%: Nova's (20, 19); tao's y is 9 more than the lights' top.
    assert_eq!(traffic_lights(1.0), (20.0, 28.0));
    // 125%: top round((65 - 14) / 2) = 26 (25.5 rounds up).
    assert_eq!(traffic_lights(1.25), (25.0, 35.0));
    assert_eq!(traffic_lights(1.5), (30.0, 41.0));
}

#[test]
fn minimum_size_grows_and_fits_the_work_area() {
    assert_eq!(min_size_within(1.0, None), (720.0, 480.0));
    assert_eq!(min_size_within(1.5, None), (1080.0, 720.0));
    assert_eq!(min_size_within(1.5, Some((1000.0, 700.0))), (1000.0, 700.0));
}

#[test]
fn load_reads_snaps_and_falls_back() {
    let dir = std::env::temp_dir().join(format!("novapdf-isize-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);

    // No folder, no file, a broken file: 100%.
    assert_eq!(InterfaceSize::load(None).get(), 1.0);
    assert_eq!(InterfaceSize::load(Some(dir.clone())).get(), 1.0);
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join(FILE), b"not json").unwrap();
    assert_eq!(InterfaceSize::load(Some(dir.clone())).get(), 1.0);

    // A hand-edited value snaps to the nearest step.
    fs::write(dir.join(FILE), br#"{"factor":1.2}"#).unwrap();
    assert_eq!(InterfaceSize::load(Some(dir.clone())).get(), 1.25);

    // save() writes what load() reads, creating the folder if needed.
    let nested = dir.join("sub");
    let state = InterfaceSize::load(Some(nested.clone()));
    state.save(1.1);
    assert_eq!(state.get(), 1.1);
    assert_eq!(InterfaceSize::load(Some(nested)).get(), 1.1);

    // Without a folder the value still holds for this run.
    let memory = InterfaceSize::load(None);
    memory.save(1.5);
    assert_eq!(memory.get(), 1.5);

    let _ = fs::remove_dir_all(&dir);
}
