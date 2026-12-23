#include "info.h"
#include "list.h"
#include "mgmt.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
const struct wl_interface ext_workspace_handle_v1_interface =
                              {.name = "ext_workspace_handle_v1", .version = 1},
                          zcosmic_workspace_handle_v1_interface = {
                              .name = "zcosmic_workspace_handle_v1",
                              .version = 1};
static struct zcosmic_toplevel_manager_v1 *mgr;
static struct zcosmic_toplevel_info_v1 *info;
typedef struct ext_foreign_toplevel_handle_v1 H;
typedef struct ext_foreign_toplevel_list_v1 L;
struct item {
  H *handle;
  int yt;
  char id[256];
};
static struct item items[512];
static unsigned count = 0;
static void nop(void *a, H *b) {}
static void closed(void *a, H *b) { ((struct item *)a)->handle = NULL; }
static void title(void *a, H *b, const char *s) {}
static void app(void *a, H *b, const char *s) {
  ((struct item *)a)->yt =
      !strcmp(s, "io.github.ungoogled_software.ungoogled_chromium.flextop."
                 "chrome-www.youtube.com__watch-Default");
}
static void ident(void *a, H *b, const char *s) {
  if (strlen(s) < 256)
    strcpy(((struct item *)a)->id, s);
}
static const struct ext_foreign_toplevel_handle_v1_listener handle = {
    .title = title,
    .app_id = app,
    .done = nop,
    .closed = closed,
    .identifier = ident};
static void add(void *a, L *b, H *c) {
  if (count >= 512)
    return;
  struct item *i = &items[count++];
  i->handle = c;
  ext_foreign_toplevel_handle_v1_add_listener(c, &handle, i);
}
static void end(void *a, L *b) {}
static const struct ext_foreign_toplevel_list_v1_listener ll = {
    .toplevel = add, .finished = end};
static void newglobal(void *a, struct wl_registry *r, uint32_t name,
                      const char *iface, uint32_t v) {
  if (!strcmp(iface, "zcosmic_toplevel_manager_v1"))
    mgr = wl_registry_bind(r, name, &zcosmic_toplevel_manager_v1_interface, 1);
  if (!strcmp(iface, "zcosmic_toplevel_info_v1") && v >= 2)
    info = wl_registry_bind(r, name, &zcosmic_toplevel_info_v1_interface, 2);
  if (!strcmp(iface, ext_foreign_toplevel_list_v1_interface.name)) {
    L *l =
        wl_registry_bind(r, name, &ext_foreign_toplevel_list_v1_interface, 1);
    ext_foreign_toplevel_list_v1_add_listener(l, &ll, NULL);
  }
}
static void del(void *a, struct wl_registry *r, uint32_t name) {}
static const struct wl_registry_listener reg = {newglobal, del};
int main(int argc, char **argv) {
  struct wl_display *d = wl_display_connect(NULL);
  if (!d)
    return 1;
  wl_registry_add_listener(wl_display_get_registry(d), &reg, NULL);
  for (int i = 0; i < 3; i++)
    if (wl_display_roundtrip(d) < 0)
      return 2;
  if (!info || !mgr)
    return 3;
  for (unsigned i = 0; i < count; i++) {
    struct item *w = &items[i];
    if (!w->yt || !w->handle || !w->id[0])
      continue;
    if (argc == 1)
      puts(w->id);
    if (argc == 3 && !strcmp(argv[1], "close") && !strcmp(argv[2], w->id)) {
      struct zcosmic_toplevel_handle_v1 *h =
          zcosmic_toplevel_info_v1_get_cosmic_toplevel(info, w->handle);
      zcosmic_toplevel_manager_v1_close(mgr, h);
      wl_display_roundtrip(d);
    }
  }
  wl_display_disconnect(d);
}
