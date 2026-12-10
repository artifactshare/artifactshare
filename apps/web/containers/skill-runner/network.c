/*
 * Preloaded into every skill script. The container has no network, so a
 * script that reaches for it would otherwise wait on a resolver that never
 * answers and then fail with an error that names no host. This makes each
 * attempt fail at once and writes one line per attempt to the file named by
 * SKILL_NETWORK_LOG ("resolve <name>" or "connect <address>:<port>"), so the
 * runner can tell the agent which hosts the script needed. Loopback and Unix
 * sockets pass through untouched.
 */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/socket.h>
#include <unistd.h>

static void record(const char *what, const char *target) {
  const char *path = getenv("SKILL_NETWORK_LOG");
  if (!path) return;
  int saved = errno;
  int fd = open(path, O_WRONLY | O_APPEND | O_CREAT | O_CLOEXEC, 0600);
  if (fd >= 0) {
    char line[320];
    int length = snprintf(line, sizeof line, "%s %s\n", what, target);
    if (length > (int)sizeof line - 1) length = sizeof line - 1;
    if (length > 0) {
      ssize_t written = write(fd, line, (size_t)length);
      (void)written;
    }
    close(fd);
  }
  errno = saved;
}

static int local_name(const char *node) {
  if (!node) return 1;
  if (strcasecmp(node, "localhost") == 0) return 1;
  size_t length = strlen(node);
  if (length > 10 && strcasecmp(node + length - 10, ".localhost") == 0) return 1;
  struct in6_addr v6;
  struct in_addr v4;
  return inet_pton(AF_INET, node, &v4) == 1 || inet_pton(AF_INET6, node, &v6) == 1;
}

int getaddrinfo(const char *node, const char *service,
                const struct addrinfo *hints, struct addrinfo **res) {
  if (!local_name(node)) {
    record("resolve", node);
    return EAI_AGAIN;
  }
  int (*real)(const char *, const char *, const struct addrinfo *,
              struct addrinfo **) = dlsym(RTLD_NEXT, "getaddrinfo");
  return real(node, service, hints, res);
}

static int outside(const struct sockaddr *addr, char *text, size_t size) {
  if (addr->sa_family == AF_INET) {
    const struct sockaddr_in *in = (const struct sockaddr_in *)addr;
    if ((ntohl(in->sin_addr.s_addr) >> 24) == 127) return 0;
    char host[INET_ADDRSTRLEN] = "";
    inet_ntop(AF_INET, &in->sin_addr, host, sizeof host);
    snprintf(text, size, "%s:%u", host, ntohs(in->sin_port));
    return 1;
  }
  if (addr->sa_family == AF_INET6) {
    const struct sockaddr_in6 *in6 = (const struct sockaddr_in6 *)addr;
    if (IN6_IS_ADDR_LOOPBACK(&in6->sin6_addr)) return 0;
    if (IN6_IS_ADDR_V4MAPPED(&in6->sin6_addr) && in6->sin6_addr.s6_addr[12] == 127)
      return 0;
    char host[INET6_ADDRSTRLEN] = "";
    inet_ntop(AF_INET6, &in6->sin6_addr, host, sizeof host);
    snprintf(text, size, "[%s]:%u", host, ntohs(in6->sin6_port));
    return 1;
  }
  return 0;
}

int connect(int fd, const struct sockaddr *addr, socklen_t length) {
  char target[INET6_ADDRSTRLEN + 16];
  if (addr && outside(addr, target, sizeof target)) {
    record("connect", target);
    errno = ENETUNREACH;
    return -1;
  }
  int (*real)(int, const struct sockaddr *, socklen_t) = dlsym(RTLD_NEXT, "connect");
  return real(fd, addr, length);
}
