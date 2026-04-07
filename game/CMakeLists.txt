cmake_minimum_required(VERSION 3.20)
project(RaveLife VERSION 0.1.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# ── WebView2 SDK (auto-download from NuGet) ──────────────────
include(FetchContent)
FetchContent_Declare(
  webview2
  URL https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/1.0.2903.40
  URL_HASH SHA256=0  # Skip hash check for now
  DOWNLOAD_NO_EXTRACT FALSE
)
FetchContent_MakeAvailable(webview2)

# Find WebView2 headers and lib after extraction
set(WEBVIEW2_DIR "${webview2_SOURCE_DIR}")
set(WEBVIEW2_INCLUDE "${WEBVIEW2_DIR}/build/native/include")
set(WEBVIEW2_LIB "${WEBVIEW2_DIR}/build/native/x64/WebView2LoaderStatic.lib")

# ── Main executable ──────────────────────────────────────────
add_executable(RaveLife WIN32
  src/main.cpp
)

target_include_directories(RaveLife PRIVATE
  ${WEBVIEW2_INCLUDE}
)

target_link_libraries(RaveLife PRIVATE
  ${WEBVIEW2_LIB}
  shlwapi
  user32
  ole32
  oleaut32
)

# Copy UI files to build output
add_custom_command(TARGET RaveLife POST_BUILD
  COMMAND ${CMAKE_COMMAND} -E copy_directory
    "${CMAKE_SOURCE_DIR}/ui"
    "$<TARGET_FILE_DIR:RaveLife>/ui"
  COMMENT "Copying UI files to build directory"
)
