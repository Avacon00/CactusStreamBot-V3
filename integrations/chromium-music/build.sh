#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p build
rev=7410f60f26c711ee4b69e42453cb913fbfeb1922
for name in info management; do
    curl -fsSL "https://raw.githubusercontent.com/pop-os/cosmic-protocols/$rev/unstable/cosmic-toplevel-$name-unstable-v1.xml" -o "build/$name.xml"
done
sha256sum -c <<'HASHES'
f1e9db30d1b69b7e9db1ff5401b1ae9bb13a13b089ad02c05c9163182fa83d91  build/info.xml
a625174bbf82304405c919bebcc43af7bf8720bb87243893e94707708fd0b224  build/management.xml
HASHES
generate() {
    wayland-scanner client-header "$1" "build/$2.h"
    wayland-scanner private-code "$1" "build/$2.c"
}
generate build/info.xml info
generate build/management.xml mgmt
generate "$(pkg-config --variable=pkgdatadir wayland-protocols)/staging/ext-foreign-toplevel-list/ext-foreign-toplevel-list-v1.xml" list
cc -Wall -O2 -Ibuild nativewin.c build/info.c build/mgmt.c build/list.c -o build/nativewin $(pkg-config --cflags --libs wayland-client)
