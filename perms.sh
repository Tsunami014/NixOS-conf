#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob

if [ "${1:-}" = "own" ]; then
  sudo chown -R "$USER" /etc/nixos/users
  exit 0
fi

cd /etc/nixos

sudo chown root:config . ./* .gitignore
sudo find . -maxdepth 1 -type f -exec chmod 660 {} +
sudo chmod 2771 programs users

sudo chown -R root:config .git programs
sudo find .git programs -type d -exec chmod 2771 {} +
sudo find .git -type f -exec chmod 660 {} +
sudo find programs -type f -exec chmod 771 {} +

for folder in users/*/; do
  folder=${folder%/}
  name=$(basename "$folder")
  sudo chown -R "$name:users" "$folder"
  if [ -f "$folder/sync.sh" ] && [ ! -L "$folder/sync.sh" ]; then
    sudo chmod +x "$folder/sync.sh"
  fi
done

sudo chmod +x perms.sh
