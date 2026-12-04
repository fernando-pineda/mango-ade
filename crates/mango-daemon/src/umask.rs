use rustix::fs::Mode;
use rustix::process::umask;

pub fn deny_shared_writes() {
    let inherited = umask(Mode::empty());
    umask(inherited | Mode::WGRP | Mode::WOTH);
}
