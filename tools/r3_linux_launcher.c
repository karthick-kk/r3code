#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <sys/wait.h>

#ifndef R3_BOOTSTRAP_TIMEOUT_MS
#define R3_BOOTSTRAP_TIMEOUT_MS 120000
#endif

/* The GPUI host embeds its web views with wry on GTK 3 + WebKitGTK 4.1 (the
   gtk 0.18 / webkit2gtk 2.0.1 crates); these are the sonames it links. */
#ifndef R3_WEBKIT_SO
#define R3_WEBKIT_SO "libwebkit2gtk-4.1.so.0"
#endif
#ifndef R3_GTK_SO
#define R3_GTK_SO "libgtk-3.so.0"
#endif
#ifndef R3_VULKAN_SO
#define R3_VULKAN_SO "libvulkan.so.1"
#endif

static int64_t monotonic_ms(void) {
    struct timespec now;
    if (clock_gettime(CLOCK_MONOTONIC, &now) != 0) return -1;
    return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

/* The supervisor owns the server until this process exits. Only its private
   bootstrap file path travels through the pipe; the credential stays in the file. */
static int start_server(const char *rust_runtime, const char *python,
                       const char *supervisor, const char *data,
                       const char *bootstrap, const char *parent) {
    int output[2];
    if (pipe(output) != 0) return -1;
    pid_t child = fork();
    if (child < 0) { close(output[0]); close(output[1]); return -1; }
    if (child == 0) {
        close(output[0]);
        if (dup2(output[1], STDOUT_FILENO) < 0) _exit(127);
        close(output[1]);
        int null_fd = open("/dev/null", O_RDWR);
        if (null_fd >= 0) { dup2(null_fd, STDIN_FILENO); dup2(null_fd, STDERR_FILENO); if (null_fd > 2) close(null_fd); }
        /* Fall back to the system Python when the bundled runtime is absent
           (AppImage built without --python-archive). The theme supervisor
           below uses the same fallback for its helper process. */
        const char *interpreter = access(python, X_OK) == 0 ? python : "/usr/bin/python3";
        execl(interpreter, "python3", "-I", "-S", "-B", supervisor,
              "--runtime", rust_runtime,
              "--data-dir", data,
              "--bootstrap-dir", bootstrap,
              "--parent", parent,
              (char *)NULL);
        _exit(127);
    }
    close(output[1]);
    struct pollfd ready = { .fd = output[0], .events = POLLIN };
    char path[PATH_MAX];
    size_t used = 0;
    int ok = 0;
    const int64_t started = monotonic_ms();
    // Partial output and interrupted waits share the same readiness budget.
    while (started >= 0 && used + 1 < sizeof(path)) {
        int64_t now = monotonic_ms();
        if (now < 0 || now - started >= R3_BOOTSTRAP_TIMEOUT_MS) break;
        int remaining = (int)(R3_BOOTSTRAP_TIMEOUT_MS - (now - started));
        int available = poll(&ready, 1, remaining);
        if (available < 0 && errno == EINTR) continue;
        if (available <= 0) break;
        ssize_t count = read(output[0], path + used, sizeof(path) - used - 1);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) break;
        char *newline = memchr(path + used, '\n', (size_t)count);
        used += (size_t)count;
        if (newline) {
            *newline = '\0';
            ok = newline != path && !memchr(path, '\0', (size_t)(newline - path))
                && setenv("T3GPUI_BOOTSTRAP_FILE", path, 1) == 0;
            break;
        }
    }
    close(output[0]);
    if (!ok) {
        kill(child, SIGTERM);
        while (waitpid(child, NULL, 0) < 0 && errno == EINTR) {}
        return -1;
    }
    return 0;
}

int main(void) {
    char exe[PATH_MAX], resolved[PATH_MAX];
    ssize_t n = readlink("/proc/self/exe", exe, sizeof(exe) - 1);
    if (n < 0) return 1;
    exe[n] = '\0';
    if (!realpath(exe, resolved)) return 1;
    char *slash = strrchr(resolved, '/');
    if (!slash) return 1;
    *slash = '\0';

    const char *home = getenv("HOME");
    if (!home || !*home) return 1;
    char data_dir[PATH_MAX], bootstrap_dir[PATH_MAX], parent[32];
    /* data and bootstrap must share one app-owned parent so the supervisor's
       single private_directory() check on data.parent covers both. */
    if (snprintf(data_dir, sizeof(data_dir), "%s/.t3codegpui/server", home) >= (int)sizeof(data_dir) ||
        snprintf(bootstrap_dir, sizeof(bootstrap_dir), "%s/.t3codegpui/bootstrap", home) >= (int)sizeof(bootstrap_dir)) return 1;
    snprintf(parent, sizeof(parent), "%ld", (long)getpid());

    char host[PATH_MAX], bundle[PATH_MAX], theme[PATH_MAX], helper[PATH_MAX];
    char python[PATH_MAX], rust_server[PATH_MAX], supervisor[PATH_MAX];
    if (snprintf(host, sizeof(host), "%s/nsh-gpui-host", resolved) >= (int)sizeof(host) ||
        snprintf(bundle, sizeof(bundle), "%s/nsh/bundle.nshc", resolved) >= (int)sizeof(bundle) ||
        snprintf(theme, sizeof(theme), "%s/nsh/theme-built.json", resolved) >= (int)sizeof(theme) ||
        snprintf(helper, sizeof(helper), "%s/theme/r3_theme_supervisor.py", resolved) >= (int)sizeof(helper) ||
        snprintf(python, sizeof(python), "%s/python/bin/python3.11", resolved) >= (int)sizeof(python) ||
        snprintf(rust_server, sizeof(rust_server), "%s/r3-server/t3code", resolved) >= (int)sizeof(rust_server) ||
        snprintf(supervisor, sizeof(supervisor), "%s/r3_server_supervisor.py", resolved) >= (int)sizeof(supervisor)) return 1;

    /* Probe runtime dependencies before any fork/spawn so a half-installed
       system gets an actionable error instead of a host that crashes later. */
    void *webkit = dlopen(R3_WEBKIT_SO, RTLD_LAZY | RTLD_LOCAL);
    if (!webkit) {
        fprintf(stderr, "Missing WebKitGTK 4.1 runtime (need %s). Install: apt install libwebkit2gtk-4.1-0 (Debian/Ubuntu) or pacman -S webkit2gtk-4.1 (Arch)\n", R3_WEBKIT_SO);
        return 1;
    }
    dlclose(webkit);

    void *gtk = dlopen(R3_GTK_SO, RTLD_LAZY | RTLD_LOCAL);
    if (!gtk) {
        fprintf(stderr, "Missing GTK 3 runtime (need %s). Install: apt install libgtk-3-0 (Debian/Ubuntu) or pacman -S gtk3 (Arch)\n", R3_GTK_SO);
        return 1;
    }
    dlclose(gtk);

    void *vulkan = dlopen(R3_VULKAN_SO, RTLD_LAZY | RTLD_LOCAL);
    if (!vulkan) {
        fprintf(stderr, "Missing Vulkan runtime (need %s). Install: apt install libvulkan1 (Debian/Ubuntu) or pacman -S vulkan-icd-loader (Arch)\n", R3_VULKAN_SO);
        return 1;
    }
    dlclose(vulkan);

    if (access("/dev/fuse", F_OK) != 0) {
        fprintf(stderr, "FUSE is required to mount the AppImage (missing /dev/fuse). Install: fuse3 libfuse2 (Debian/Ubuntu) or fuse2 fuse3 (Arch) (or run with --appimage-extract-and-run if FUSE cannot be installed)\n");
        return 1;
    }

    unsetenv("T3GPUI_LOCAL_STARTUP_FAILED");
    if (!getenv("T3GPUI_BOOTSTRAP_FILE")) {
        if (access(rust_server, X_OK) != 0 || start_server(rust_server, python, supervisor, data_dir, bootstrap_dir, parent) != 0) {
            fprintf(stderr, "Could not start the local server\n");
            if (setenv("T3GPUI_LOCAL_STARTUP_FAILED", "1", 1) != 0) return 1;
            return 1;
        }
        setenv("T3GPUI_CLI_HOME", data_dir, 1);
        setenv("T3GPUI_CLI_ENTRY", rust_server, 1);
    }

    FILE *file = fopen(theme, "r");
    if (file) {
        char value[4096];
        size_t length = fread(value, 1, sizeof(value) - 1, file);
        fclose(file);
        value[length] = '\0';
        if (length) setenv("T3GPUI_BUILT_THEME", value, 1);
    }

    snprintf(parent, sizeof(parent), "%ld", (long)getpid());
    pid_t child = fork();
    if (child == 0) {
        setsid();
        int null_fd = open("/dev/null", O_RDWR);
        if (null_fd >= 0) { dup2(null_fd, 0); dup2(null_fd, 1); dup2(null_fd, 2); if (null_fd > 2) close(null_fd); }
        const char *interpreter = access(python, X_OK) == 0 ? python : "/usr/bin/python3";
        execl(interpreter, "python3", "-I", "-S", "-B", helper, parent, (char *)NULL);
        _exit(127);
    }

    char *const args[] = {host, "--bundle", bundle, "--app-id", "com.example.t3ui",
                          "--window-title", "R3 Code", "--wait-for-ui",
                          "--window-size", "1280x800", NULL};
    /* The terminal, preview and browser are WebKitGTK web views, which embed
       only into an X11 window; GPUI picks Wayland over X11 when WAYLAND_DISPLAY
       is set, and the web view then fails ("WebView needs an X11 window"). When
       an X server (or XWayland) is reachable, run the host on it so the web
       views embed. A Wayland-only session without DISPLAY keeps the native
       Wayland window. On a Wayland session routing to X11 means Xwayland, whose
       WebKit DMA-BUF renderer often cannot allocate GBM buffers (pages stay
       transparent/black); the host docs (native/web.rs) say to set
       WEBKIT_DISABLE_DMABUF_RENDERER=1 there. Only if the user has not set it. */
    if (getenv("DISPLAY") && *getenv("DISPLAY")) {
        const char *session = getenv("XDG_SESSION_TYPE");
        unsetenv("WAYLAND_DISPLAY");
        if (session && strcmp(session, "wayland") == 0) {
            setenv("WEBKIT_DISABLE_DMABUF_RENDERER", "1", 0);
        }
    }
    /* Display scaling: do not touch it. GPUI's X11 backend reads Xft.dpi
       (which Wayland compositors set to 96 * fractional scale for Xwayland
       clients) and renders at that scale, matching native apps. An explicit
       GPUI_X11_SCALE_FACTOR set by the user always wins for a manual
       override. */
    execv(host, args);
    perror("Could not launch R3 Code");
    return 1;
}
