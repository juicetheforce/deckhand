#include "output-name.h"

#include <string.h>

/* The kernel's prefix, and mutter's for the same kind of connector: only those
 * that differ. The same table as src/connector-names.ts's MUTTER_PREFIXES. */
static const char *const mutter_prefixes[][2] = {
  { "HDMI-A-", "HDMI-" },
  { "Unknown-", "None-" },
  { "Writeback-", "WRITEBACK-" },
};

/* Whether `have` is mutter's spelling of the kernel's name `want`. */
static int is_mutter_spelling(const char *have, const char *want) {
  for (size_t i = 0; i < sizeof mutter_prefixes / sizeof *mutter_prefixes; i++) {
    const char *kernel = mutter_prefixes[i][0], *mutter = mutter_prefixes[i][1];
    size_t k = strlen(kernel), m = strlen(mutter);
    /* The same number after each prefix, and a number there at all. */
    if (!strncmp(want, kernel, k) && want[k] && !strncmp(have, mutter, m) && !strcmp(have + m, want + k)) return 1;
  }
  return 0;
}

int output_name_rank(const char *have, const char *want) {
  if (!have || !want || !*have || !*want) return 0;
  if (!strcmp(have, want)) return 2;
  return is_mutter_spelling(have, want);
}

int output_pick(const char *const *names, int n, const char *want) {
  int best = -1, best_rank = 0;
  for (int i = 0; i < n; i++) {
    int rank = output_name_rank(names[i], want);
    if (rank > best_rank) best = i, best_rank = rank;
  }
  return best;
}
