#!/bin/sh
set -eu
qa_package_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) qa_platform=darwin-arm64 ;;
  Darwin-x86_64) qa_platform=darwin-x64 ;;
  *) printf '%s\n' 'Run this installer on a supported Mac.' >&2; exit 1 ;;
esac
qa_name="quarslab-qa-personal-p5-ab-preview-$qa_platform"
qa_zip="$qa_package_dir/$qa_name.zip"
if [ ! -r "$qa_zip" ] || [ ! -r "$qa_zip.sha256" ]; then
  printf '%s\n' "Place $qa_name.zip and its .sha256 file beside this installer." >&2
  exit 1
fi
qa_expected=$(/usr/bin/awk 'NR == 1 { print $1 }' "$qa_zip.sha256")
qa_actual=$(/usr/bin/shasum -a 256 "$qa_zip" | /usr/bin/awk '{ print $1 }')
if [ "${#qa_expected}" -ne 64 ] || [ "$qa_actual" != "$qa_expected" ]; then
  printf '%s\n' 'Archive SHA-256 mismatch. Verify the ZIP and checksum with the provider.' >&2
  exit 1
fi
mkdir -p "$HOME/Applications"
qa_install=$(/usr/bin/mktemp -d "$HOME/Applications/quarslab-qa.XXXXXX")
/usr/bin/unzip -q "$qa_zip" -d "$qa_install"
qa_app="$qa_install/$qa_name"
printf 'Installed in %s\n' "$qa_app"
printf 'Use Start QA Demo.command for practice, Start QA.command for your sites, and Stop QA.command to stop.\n'
exec "$qa_app/Start QA Demo.command" "$@"
