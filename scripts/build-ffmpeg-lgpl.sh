#!/bin/sh
# Build the ffmpeg and ffprobe we ship: FFmpeg 8.0.1 from ffmpeg.org, LGPL only (no x264, no x265, no
# GPL or "nonfree" parts), linked statically, using nothing but macOS's own libraries.
#
#   scripts/build-ffmpeg-lgpl.sh          ->  vendor/ffmpeg/{ffmpeg,ffprobe,LICENSE-ffmpeg.txt}
#
# Needs Xcode's command line tools. Takes about a minute. H.264 comes out of Apple's VideoToolbox
# encoder (export.ts picks it when there's no x264); AAC from AudioToolbox. Decoders are ffmpeg's own
# (H.264, HEVC, ProRes, VP9, AAC, MP3, Opus, FLAC, PNG, JPEG...), plus VideoToolbox for the hardware.
set -eu
VERSION=8.0.1
URL="https://ffmpeg.org/releases/ffmpeg-$VERSION.tar.xz"
SHA256=05ee0b03119b45c0bdb4df654b96802e909e0a752f72e4fe3794f487229e5a41 # of the tarball, checked below
here="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

cd "$work"
curl -fsSLO "$URL"
echo "$SHA256  ffmpeg-$VERSION.tar.xz" | shasum -a 256 -c -
tar xf "ffmpeg-$VERSION.tar.xz"
cd "ffmpeg-$VERSION"
./configure --prefix="$work/out" \
  --disable-gpl --disable-version3 --disable-nonfree --disable-autodetect \
  --enable-zlib --enable-bzlib --enable-videotoolbox --enable-audiotoolbox \
  --disable-ffplay --disable-doc --disable-debug --enable-static --disable-shared
make -j"$(sysctl -n hw.ncpu)"
make install

# the build must not have picked up anything it shouldn't
if "$work/out/bin/ffmpeg" -hide_banner -encoders 2>/dev/null | grep -qE "libx264|libx265"; then echo "error: a GPL encoder got in" >&2; exit 1; fi
if otool -L "$work/out/bin/ffmpeg" | tail -n +2 | awk '{print $1}' | grep -qv "^/System\|^/usr/lib"; then echo "error: the build links libraries from outside macOS" >&2; exit 1; fi

mkdir -p "$here/vendor/ffmpeg"
cp "$work/out/bin/ffmpeg" "$work/out/bin/ffprobe" "$here/vendor/ffmpeg/"
cat > "$here/vendor/ffmpeg/LICENSE-ffmpeg.txt" <<TXT
This app includes the programs ffmpeg and ffprobe from FFmpeg $VERSION (https://ffmpeg.org), which are
licensed under the GNU Lesser General Public License, version 2.1 or later
(https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html).

They are the unmodified FFmpeg source, built without any GPL or non-free components (no x264, no x265),
as separate programs linked only against the system libraries of macOS. The source is
$URL
(SHA-256 $SHA256)
and the exact build command is in scripts/build-ffmpeg-lgpl.sh in this app's repository. You may replace
these programs with your own build of FFmpeg: set STUDIO_FFMPEG and STUDIO_FFPROBE to their paths.
TXT
cp "$work/ffmpeg-$VERSION/COPYING.LGPLv2.1" "$here/vendor/ffmpeg/COPYING.LGPLv2.1"
echo "built $here/vendor/ffmpeg ($("$here/vendor/ffmpeg/ffmpeg" -version | head -1))"
