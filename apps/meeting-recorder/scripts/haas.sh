#!/usr/bin/env bash
# Builds the speech runtime into $1: on Windows once for the CPU and once for Vulkan, into cpu and
# vulkan, on a Mac once for both the CPU and the GPU, into metal.
set -euo pipefail

out=$1
work=$RUNNER_TEMP/haas
check=(shasum -a 256 -c)
if [[ $RUNNER_OS == Windows ]]; then
  work=$(cygpath -m "$work")
  check=(sha256sum -c)
fi
mkdir -p "$work"

commit=e8764a8b01a3db66b1260eb43b424c3a3536828a
source=$work/Haas-ASR-$commit/ondevice/gguf

download() { # url, sha256, file
  curl -fsSL --retry 3 -o "$work/$3" "$1"
  (cd "$work" && echo "$2  $3" | "${check[@]}")
}

build() { # name, folder of the program, more options for cmake
  local name=$1 folder=$2
  shift 2
  # No OpenMP spares the user a library.
  cmake -S "$source" -B "$work/$name" -DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF "$@"
  cmake --build "$work/$name" --config Release --target haas-gguf --parallel
  mkdir -p "$out/$name"
  cp "$work/$name/$folder"/haas-gguf* "$out/$name/"
}

download "https://github.com/third-intelligence/Haas-ASR/archive/$commit.tar.gz" \
  4a19b324c49e8eff792527393f080bd55a2b5cfa171e88b0ea602a178c8f0dc4 haas.tar.gz
(cd "$work" && tar -xzf haas.tar.gz)

if [[ $RUNNER_OS == macOS ]]; then
  # What every Apple chip can do. The Mac that builds may have an Intel chip.
  build metal . -DCMAKE_OSX_ARCHITECTURES=arm64 -DGGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16
  exit
fi

sdk=1.4.370.0
download "https://sdk.lunarg.com/sdk/download/$sdk/windows/vulkansdk-windows-X64-$sdk.exe" \
  05b984f7279c82b5e4cee9db326ade1f759230fa07a37f5f1f486f158f3a4102 setup-sdk.exe
"$work/setup-sdk.exe" --root "$(cygpath -w "$work/sdk")" --accept-licenses --default-answer --confirm-command install
VULKAN_SDK=$(cygpath -w "$work/sdk")
export VULKAN_SDK

# Without the manifest, Windows garbles paths with Japanese letters. The static runtime spares the
# user the Visual C++ redistributable.
windows=(
  -DCMAKE_POLICY_DEFAULT_CMP0091=NEW
  -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded
  "-DCMAKE_EXE_LINKER_FLAGS=/MANIFEST:EMBED /MANIFESTINPUT:$(cygpath -m "$PWD/packaging/utf8.manifest")"
)
build cpu Release "${windows[@]}" -DHAAS_GGUF_VULKAN=OFF
build vulkan Release "${windows[@]}" -DHAAS_GGUF_VULKAN=ON
