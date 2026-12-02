#!/bin/bash
set -e

script_dir="$( cd -- "$(dirname -- "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd -P )"
arguments_file=$(cygpath -u "$PAIRDROP_ARGUMENTS_FILE")
paths=()

while IFS= read -r encoded_path; do
    encoded_path=${encoded_path%$'\r'}
    [[ -z "$encoded_path" ]] && continue
    windows_path=$(printf '%s' "$encoded_path" | base64 --decode)
    paths+=("$(cygpath -u "$windows_path")")
done < "$arguments_file"

exec "$script_dir/pairdrop.sh" "${paths[@]}"
