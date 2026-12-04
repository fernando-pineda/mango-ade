#!/bin/sh
set -eu

usage() {
    echo "usage: install.sh [--no-service] [--no-app] [--no-tools] [--app-dir <dir>] [--from <release url>]" >&2
    exit 2
}

wait_for_daemon() {
    mango_bin=$1
    label=$2
    tries=0
    until "$mango_bin" ping > /dev/null 2>&1; do
        tries=$((tries + 1))
        if [ "$tries" -ge 50 ]; then
            echo "install.sh: $label did not answer within 10 seconds" >&2
            return 1
        fi
        sleep 0.2
    done
    return 0
}

install_macos_app() {
    release_url=$1
    arch=$2
    stage_dir=$3
    app_dir=$4

    mkdir -p "$app_dir"
    if [ ! -w "$app_dir" ]; then
        echo "install.sh: cannot write to $app_dir" >&2
        exit 1
    fi

    staged_zip=$stage_dir/Mango.app.zip
    unpack_dir=$stage_dir/unpack
    mkdir -p "$unpack_dir"
    curl -fsSL -o "$staged_zip" "$release_url/Mango-macos-$arch.app.zip"
    if command -v ditto > /dev/null 2>&1; then
        ditto -x -k "$staged_zip" "$unpack_dir"
    else
        unzip -q "$staged_zip" -d "$unpack_dir"
    fi
    if [ ! -d "$unpack_dir/Mango.app" ]; then
        echo "install.sh: Mango-macos-$arch.app.zip did not contain Mango.app" >&2
        exit 1
    fi
    xattr -dr com.apple.quarantine "$unpack_dir/Mango.app" > /dev/null 2>&1 || true

    staged_app_dest=$app_dir/.Mango.app.$$
    rm -rf "$staged_app_dest"
    mv "$unpack_dir/Mango.app" "$staged_app_dest"
    rm -rf "$app_dir/Mango.app"
    mv "$staged_app_dest" "$app_dir/Mango.app"
    xattr -dr com.apple.quarantine "$app_dir/Mango.app" > /dev/null 2>&1 || true
    echo "installed $app_dir/Mango.app"
}

install_tools() {
    release_url=$1
    stage_dir=$2
    bin_dir=$3

    bun_bin=$(command -v bun || true)
    if [ -z "$bun_bin" ] && [ -x "$HOME/.bun/bin/bun" ]; then
        bun_bin=$HOME/.bun/bin/bun
    fi
    if [ -z "$bun_bin" ]; then
        echo "install.sh: mango-tools needs bun 1.3 or newer (https://bun.sh); install it and run install.sh again, or pass --no-tools" >&2
        exit 1
    fi

    mkdir -p "$stage_dir/tools"
    if ! curl -fsSL -o "$stage_dir/mango-tools.tgz" "$release_url/mango-tools.tgz" || ! tar -xzf "$stage_dir/mango-tools.tgz" -C "$stage_dir/tools"; then
        echo "install.sh: this release has no usable mango-tools.tgz; pass --no-tools or retry after the next release" >&2
        exit 1
    fi
    if ! PATH="$bin_dir:$(dirname "$bun_bin"):$PATH" "$bun_bin" "$stage_dir/tools/package/core/setup.ts" --add mango-mem,mango-wiki,mango-orchestration < /dev/null; then
        echo "install.sh: mango-tools did not install; fix the items above and run install.sh again, or pass --no-tools" >&2
        exit 1
    fi
}

main() {
    release_url=https://github.com/fernando-pineda/mango-ade/releases/latest/download
    service=yes
    app=yes
    tools=yes
    app_dir=$HOME/Applications

    while [ $# -gt 0 ]; do
        case $1 in
            --no-service) service=no ;;
            --no-app) app=no ;;
            --no-tools) tools=no ;;
            --app-dir)
                [ $# -ge 2 ] || usage
                [ -n "$2" ] || usage
                app_dir=$2
                shift
                ;;
            --from)
                [ $# -ge 2 ] || usage
                release_url=$2
                shift
                ;;
            *) usage ;;
        esac
        shift
    done

    case $(uname -s) in
        Linux) os=linux ;;
        Darwin) os=macos ;;
        *) os=$(uname -s) ;;
    esac
    case $(uname -m) in
        x86_64 | amd64) arch=x86_64 ;;
        arm64 | aarch64) arch=aarch64 ;;
        *) arch=$(uname -m) ;;
    esac
    case $os-$arch in
        linux-x86_64 | macos-aarch64) ;;
        *)
            echo "install.sh: no release build for $os-$arch" >&2
            exit 1
            ;;
    esac

    bin_dir=$HOME/.local/bin
    skill_dir=$HOME/.claude/skills/mango
    mango=$bin_dir/mango
    mkdir -p "$bin_dir" "$skill_dir"

    stage_dir=$(mktemp -d "${TMPDIR:-/tmp}/mango-install.XXXXXX")
    staged_app_dest=
    trap 'rm -rf "$stage_dir" "$staged_app_dest"' EXIT

    staged_binary=$stage_dir/mango
    staged_skill=$stage_dir/SKILL.md
    curl -fsSL -o "$staged_binary" "$release_url/mango-$os-$arch"
    chmod 755 "$staged_binary"
    curl -fsSL -o "$staged_skill" "$release_url/SKILL.md"
    if [ "$tools" = yes ]; then
        install_tools "$release_url" "$stage_dir" "$bin_dir"
    fi
    mv -f "$staged_binary" "$mango"
    mv -f "$staged_skill" "$skill_dir/SKILL.md"
    if [ "$os" = macos ]; then
        xattr -dr com.apple.quarantine "$mango" > /dev/null 2>&1 || true
    fi
    echo "installed $mango and $skill_dir/SKILL.md"

    if [ "$os" = macos ] && [ "$app" = yes ]; then
        install_macos_app "$release_url" "$arch" "$stage_dir" "$app_dir"
        staged_app_dest=
    fi

    if [ "$os" = linux ] && [ "$service" = yes ]; then
        unit_dir=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
        mkdir -p "$unit_dir"
        printf '%s\n' \
            '[Unit]' \
            'Description=mango daemon' \
            '' \
            '[Service]' \
            'ExecStart=%h/.local/bin/mango daemon' \
            'Restart=on-failure' \
            'KillMode=process' \
            '' \
            '[Install]' \
            'WantedBy=default.target' \
            > "$unit_dir/mango.service"
        systemctl --user daemon-reload
        systemctl --user enable mango.service
        systemctl --user restart mango.service
        wait_for_daemon "$mango" "mango.service" || true
    elif [ "$os" = macos ] && [ "$service" = yes ]; then
        if ! "$mango" ping > /dev/null 2>&1; then
            daemon_bin=$mango
            if [ "$app" = yes ] && [ -x "$app_dir/Mango.app/Contents/MacOS/mango" ]; then
                daemon_bin=$app_dir/Mango.app/Contents/MacOS/mango
            fi
            state_dir=${XDG_STATE_HOME:-$HOME/.local/state}/mango
            mkdir -p "$state_dir"
            chmod 700 "$state_dir"
            (umask 077 && touch "$state_dir/daemon.log")
            nohup "$daemon_bin" daemon --local >> "$state_dir/daemon.log" 2>&1 < /dev/null &
            wait_for_daemon "$mango" "mango daemon" || true
        fi
    fi

    case :$PATH: in
        *:"$bin_dir":*) ;;
        *) echo "add $bin_dir to PATH to run mango" ;;
    esac

    if ! "$mango" doctor; then
        echo "mango is installed; fix the missing items above"
    fi
}

main "$@"