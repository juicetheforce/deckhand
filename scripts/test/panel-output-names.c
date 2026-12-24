/*
 * The display helper's output lookup (panel/output-name.c), on its own:
 * a name as the kernel gives it, mutter's spelling of it, and the name as
 * given winning wherever it is in the list. Built and run by
 * panel-output-names.test.sh, which passes the daemon's table
 * (src/connector-names.ts) as arguments, kernel and mutter names in pairs.
 */
#include <stdio.h>
#include <string.h>

#include "../../panel/output-name.h"

static int failures;

static void pick(const char *what, const char *const *names, int n, const char *want, int expect) {
  int got = output_pick(names, n, want);
  if (got != expect) {
    printf("FAIL %s: %s picked %d, wanted %d\n", what, want, got, expect);
    failures++;
  } else {
    printf("ok   %s\n", what);
  }
}

int main(int argc, char **argv) {
  { const char *n[] = { "DP-2", "HDMI-1" }; pick("mutter's HDMI-1 for the kernel's HDMI-A-1", n, 2, "HDMI-A-1", 1); }
  { const char *n[] = { "HDMI-A-1", "DP-2" }; pick("the kernel's name, as KWin gives it", n, 2, "HDMI-A-1", 0); }
  { const char *n[] = { "HDMI-1", "HDMI-A-1" }; pick("the name as given wins, after a spelling", n, 2, "HDMI-A-1", 1); }
  { const char *n[] = { "HDMI-A-1", "HDMI-1" }; pick("the name as given wins, before a spelling", n, 2, "HDMI-A-1", 0); }
  { const char *n[] = { "DP-2", "HDMI-1" }; pick("DP is DP to both", n, 2, "DP-2", 0); }
  { const char *n[] = { "HDMI-1" }; pick("a name given in mutter's spelling is found as given", n, 1, "HDMI-1", 0); }
  { const char *n[] = { "HDMI-A-1" }; pick("no spelling back from mutter's to the kernel's", n, 1, "HDMI-1", -1); }
  { const char *n[] = { "HDMI-10" }; pick("HDMI-A-1 is not HDMI-10", n, 1, "HDMI-A-1", -1); }
  { const char *n[] = { "HDMI-1" }; pick("HDMI-A-10 is not HDMI-1", n, 1, "HDMI-A-10", -1); }
  { const char *n[] = { "HDMI-1", "HDMI-10" }; pick("HDMI-A-10 is HDMI-10", n, 2, "HDMI-A-10", 1); }
  { const char *n[] = { "HDMI-B-1" }; pick("HDMI-B is HDMI-B to both", n, 1, "HDMI-B-1", 0); }
  { const char *n[] = { "HDMI-" }; pick("a kind with no number has no spelling", n, 1, "HDMI-A-", -1); }
  { const char *n[] = { "Virtual-1", "WL-1" }; pick("a headless KWin's outputs", n, 2, "HDMI-A-1", -1); }
  { const char *n[] = { NULL, "", "HDMI-1" }; pick("outputs not there or not named yet are passed over", n, 3, "HDMI-A-1", 2); }
  { const char *n[] = { "HDMI-1" }; pick("no name wanted finds nothing", n, 1, "", -1); }
  /* The daemon's table, pair by pair: each kernel name finds mutter's, and itself first. */
  for (int i = 1; i + 1 < argc; i += 2) {
    char what[160];
    const char *spelt[] = { argv[i + 1] };
    snprintf(what, sizeof what, "the daemon's table: %s is %s", argv[i], argv[i + 1]);
    pick(what, spelt, 1, argv[i], 0);
    const char *both[] = { argv[i + 1], argv[i] };
    snprintf(what, sizeof what, "the daemon's table: %s as given wins over %s", argv[i], argv[i + 1]);
    pick(what, both, 2, argv[i], 1);
  }
  if (argc < 3) { printf("FAIL the daemon's table was not passed\n"); failures++; }
  printf(failures ? "panel-output-names: %d FAILED\n" : "panel-output-names: all passed%.0d\n", failures);
  return failures != 0;
}
