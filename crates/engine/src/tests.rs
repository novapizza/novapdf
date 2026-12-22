use super::*;

#[test]
fn owned_backing_exposes_its_bytes() {
    assert_eq!(Backing::Owned(vec![1, 2, 3]).bytes(), &[1, 2, 3]);
}

#[test]
fn borrowed_backing_reads_through_its_owner() {
    assert_eq!(Backing::Borrowed(Box::new(vec![4u8, 5])).bytes(), &[4, 5]);
}
