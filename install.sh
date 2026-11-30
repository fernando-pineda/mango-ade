#!/bin/sh
set -eu

usage() {
    echo "usage: install.sh [--no-service] [--from <release url>]" >&2
    exit 2
}

main() {
    release_url=https://github.com/fernando-pineda/mango-ade/releases/latest/download
    service=yes

    while [ $# -gt 0 ]; do
        case $1 in
            --no-service) service=no ;;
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

    staged_binary=$bin_dir/.mango-install.$$
    staged_skill=$skill_dir/.SKILL.md.$$
    trap 'rm -f "$staged_binary" "$staged_skill"' EXIT

    curl -fsSL -o "$staged_binary" "$release_url/mango-$os-$arch"
    chmod 755 "$staged_binary"
    mv -f "$staged_binary" "$mango"
    curl -fsSL -o "$staged_skill" "$release_url/SKILL.md"
    mv -f "$staged_skill" "$skill_dir/SKILL.md"
    echo "installed $mango and $skill_dir/SKILL.md"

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
        tries=0
        until "$mango" ping > /dev/null 2>&1; do
            tries=$((tries + 1))
            if [ "$tries" -ge 50 ]; then
                echo "install.sh: mango.service did not answer within 10 seconds" >&2
                break
            fi
            sleep 0.2
        done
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
