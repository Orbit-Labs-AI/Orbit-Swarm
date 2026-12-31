/* Orbit Swarm minimal cross-OS PTY helper (S143): forkpty + poll + ioctl(TIOCSWINSZ) + fd 3 JSON control. */
#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#define _DEFAULT_SOURCE
#define _POSIX_C_SOURCE 200809L
#endif

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>

#if defined(__APPLE__)
#include <util.h>
#else
#include <pty.h>
#endif

static volatile sig_atomic_t got_chld = 0;
static void on_chld(int sig) { (void)sig; got_chld = 1; }

static int write_all(int fd, const char *buf, size_t len) {
  while (len > 0) {
    ssize_t n = write(fd, buf, len);
    if (n < 0) {
      if (errno == EINTR) continue;
      if (errno == EAGAIN || errno == EWOULDBLOCK) {
        struct pollfd p = { .fd = fd, .events = POLLOUT };
        poll(&p, 1, 50);
        continue;
      }
      return -1;
    }
    buf += n;
    len -= (size_t)n;
  }
  return 0;
}

static int parse_int_field(const char *line, const char *key, int *out) {
  const char *p = strstr(line, key);
  if (!p) return 0;
  p += strlen(key);
  while (*p == ' ' || *p == ':' || *p == '\t') p++;
  char *end = NULL;
  long v = strtol(p, &end, 10);
  if (end == p || v < 1 || v > 1000) return 0;
  *out = (int)v;
  return 1;
}

int main(int argc, char **argv) {
  if (argc < 4) {
    fprintf(stderr, "usage: swarm-pty <cols> <rows> [--] <program> [args...]\n");
    return 2;
  }
  int cols = atoi(argv[1]);
  int rows = atoi(argv[2]);
  if (cols < 1 || cols > 1000 || rows < 1 || rows > 1000) {
    fprintf(stderr, "swarm-pty: invalid terminal dimensions\n");
    return 2;
  }
  int argi = 3;
  if (strcmp(argv[argi], "--") == 0) argi++;
  if (argi >= argc) {
    fprintf(stderr, "swarm-pty: missing program\n");
    return 2;
  }

  int go_pipe[2], ready_pipe[2];
  if (pipe(go_pipe) != 0 || pipe(ready_pipe) != 0) {
    perror("pipe");
    return 1;
  }
  fcntl(go_pipe[0], F_SETFD, FD_CLOEXEC);
  fcntl(go_pipe[1], F_SETFD, FD_CLOEXEC);
  fcntl(ready_pipe[0], F_SETFD, FD_CLOEXEC);
  fcntl(ready_pipe[1], F_SETFD, FD_CLOEXEC);
  fcntl(3, F_SETFD, FD_CLOEXEC);

  struct winsize ws;
  memset(&ws, 0, sizeof(ws));
  ws.ws_col = (unsigned short)cols;
  ws.ws_row = (unsigned short)rows;

  struct sigaction sa;
  memset(&sa, 0, sizeof(sa));
  sa.sa_handler = on_chld;
  sa.sa_flags = SA_NOCLDSTOP;
  sigaction(SIGCHLD, &sa, NULL);
  signal(SIGPIPE, SIG_IGN);

  int master = -1;
  pid_t pid = forkpty(&master, NULL, NULL, &ws);
  if (pid < 0) {
    perror("forkpty");
    return 1;
  }
  if (pid == 0) {
    /* Child: forkpty already finished login_tty/setsid before returning 0; signal parent before blocking on go_pipe. */
    close(go_pipe[1]);
    close(ready_pipe[0]);
    close(3);
    char rdy = 'R';
    if (write(ready_pipe[1], &rdy, 1) < 0) {}
    close(ready_pipe[1]);
    char token = 0;
    ssize_t r;
    do { r = read(go_pipe[0], &token, 1); } while (r < 0 && errno == EINTR);
    close(go_pipe[0]);
    if (r != 1 || token != 'G') _exit(125);
    execvp(argv[argi], &argv[argi]);
    _exit(127);
  }

  close(go_pipe[0]);
  close(ready_pipe[1]);
  /* Wait until child finishes forkpty's setsid() so parent's identity(pid) always observes group == pid. */
  char rdy_byte = 0;
  ssize_t rr;
  do { rr = read(ready_pipe[0], &rdy_byte, 1); } while (rr < 0 && errno == EINTR);
  close(ready_pipe[0]);

  fcntl(master, F_SETFL, O_NONBLOCK);
  fcntl(STDIN_FILENO, F_SETFL, O_NONBLOCK);
  fcntl(3, F_SETFL, O_NONBLOCK);

  char hello[128];
  int hlen = snprintf(hello, sizeof(hello), "{\"pid\":%ld,\"pgid\":%ld}\n", (long)pid, (long)pid);
  if (hlen > 0) write_all(3, hello, (size_t)hlen);

  int started = 0;
  int stdin_open = 1;
  int ctrl_open = 1;
  int pty_open = 1;
  int child_reaped = 0;
  int status = 0;
  char ctrl_buf[4096];
  size_t ctrl_len = 0;
  char io_buf[16384];

  while (!child_reaped || pty_open) {
    if (!child_reaped) {
      got_chld = 0;
      pid_t w = waitpid(pid, &status, WNOHANG);
      if (w == pid) child_reaped = 1;
    }

    struct pollfd fds[3];
    int nfds = 0;
    int idx_pty = -1, idx_in = -1, idx_ctrl = -1;
    if (pty_open) { idx_pty = nfds; fds[nfds++] = (struct pollfd){ .fd = master, .events = POLLIN }; }
    if (stdin_open && started && !child_reaped) { idx_in = nfds; fds[nfds++] = (struct pollfd){ .fd = STDIN_FILENO, .events = POLLIN }; }
    if (ctrl_open && !child_reaped) { idx_ctrl = nfds; fds[nfds++] = (struct pollfd){ .fd = 3, .events = POLLIN }; }
    if (nfds == 0) break;

    int rc = poll(fds, (nfds_t)nfds, (child_reaped || got_chld) ? 10 : 100);
    if (rc < 0) {
      if (errno == EINTR) continue;
      break;
    }

    if (idx_pty >= 0 && (fds[idx_pty].revents & (POLLIN | POLLHUP | POLLERR))) {
      for (;;) {
        ssize_t n = read(master, io_buf, sizeof(io_buf));
        if (n > 0) {
          if (write_all(STDOUT_FILENO, io_buf, (size_t)n) < 0) { pty_open = 0; break; }
        } else if (n == 0) {
          pty_open = 0;
          break;
        } else if (errno == EAGAIN || errno == EWOULDBLOCK) {
          break;
        } else if (errno == EINTR) {
          continue;
        } else {
          pty_open = 0;
          break;
        }
      }
    }

    if (idx_in >= 0 && (fds[idx_in].revents & (POLLIN | POLLHUP | POLLERR))) {
      for (;;) {
        ssize_t n = read(STDIN_FILENO, io_buf, sizeof(io_buf));
        if (n > 0) {
          if (write_all(master, io_buf, (size_t)n) < 0) { stdin_open = 0; break; }
        } else if (n == 0) {
          stdin_open = 0;
          break;
        } else if (errno == EAGAIN || errno == EWOULDBLOCK) {
          break;
        } else if (errno == EINTR) {
          continue;
        } else {
          stdin_open = 0;
          break;
        }
      }
    }

    if (idx_ctrl >= 0 && (fds[idx_ctrl].revents & (POLLIN | POLLHUP | POLLERR))) {
      for (;;) {
        if (ctrl_len >= sizeof(ctrl_buf) - 1) ctrl_len = 0;
        ssize_t n = read(3, ctrl_buf + ctrl_len, sizeof(ctrl_buf) - 1 - ctrl_len);
        if (n > 0) {
          ctrl_len += (size_t)n;
          ctrl_buf[ctrl_len] = '\0';
          char *nl;
          while ((nl = strchr(ctrl_buf, '\n')) != NULL) {
            *nl = '\0';
            if (!started && strstr(ctrl_buf, "\"go\":true") != NULL) {
              char g = 'G';
              if (write(go_pipe[1], &g, 1) < 0) {}
              close(go_pipe[1]);
              go_pipe[1] = -1;
              started = 1;
            } else {
              int nc = 0, nr = 0;
              if (parse_int_field(ctrl_buf, "\"cols\"", &nc) && parse_int_field(ctrl_buf, "\"rows\"", &nr)) {
                struct winsize nws;
                memset(&nws, 0, sizeof(nws));
                nws.ws_col = (unsigned short)nc;
                nws.ws_row = (unsigned short)nr;
                ioctl(master, TIOCSWINSZ, &nws);
                pid_t fg = tcgetpgrp(master);
                if (fg > 1) kill(-fg, SIGWINCH);
                else kill(-pid, SIGWINCH);
              }
            }
            size_t rem = ctrl_len - (size_t)(nl - ctrl_buf + 1);
            memmove(ctrl_buf, nl + 1, rem);
            ctrl_len = rem;
            ctrl_buf[ctrl_len] = '\0';
          }
        } else if (n == 0) {
          ctrl_open = 0;
          if (!started && go_pipe[1] >= 0) {
            /* EOF before go aborts child before exec */
            close(go_pipe[1]);
            go_pipe[1] = -1;
          }
          break;
        } else if (errno == EAGAIN || errno == EWOULDBLOCK) {
          break;
        } else if (errno == EINTR) {
          continue;
        } else {
          ctrl_open = 0;
          break;
        }
      }
    }

    if (child_reaped && rc == 0) break;
  }

  if (go_pipe[1] >= 0) close(go_pipe[1]);
  if (!child_reaped) {
    while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
  }
  close(master);

  char bye[128];
  int blen = 0;
  if (WIFEXITED(status)) {
    blen = snprintf(bye, sizeof(bye), "{\"exit\":%d,\"signal\":null}\n", WEXITSTATUS(status));
  } else if (WIFSIGNALED(status)) {
    blen = snprintf(bye, sizeof(bye), "{\"exit\":null,\"signal\":%d}\n", WTERMSIG(status));
  } else {
    blen = snprintf(bye, sizeof(bye), "{\"exit\":1,\"signal\":null}\n");
  }
  if (blen > 0 && ctrl_open) write_all(3, bye, (size_t)blen);
  return 0;
}
