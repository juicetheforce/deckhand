/*
 * Finding an output by the name the daemon gives, which is the kernel's
 * connector name (/sys/class/drm: card1-HDMI-A-1 is HDMI-A-1).
 *
 * KWin tells Wayland clients the kernel's names. Mutter does not, for three
 * kinds of connector: it says HDMI-1 for the kernel's HDMI-A-1, None-1 for
 * Unknown-1 and WRITEBACK-1 for Writeback-1 (mutter 50.1's
 * meta_connector_type_get_name against the kernel's drm_connector_enum_list,
 * both read; HDMI-1 measured on GNOME 50.1). So a name is tried as given and
 * then as mutter spells it, and **a name as given always wins**: on KDE
 * nothing changes. src/connector-names.ts keeps the same table, for the
 * daemon; scripts/test/panel-output-names.test.sh holds the two equal.
 */
#ifndef DECKHAND_OUTPUT_NAME_H
#define DECKHAND_OUTPUT_NAME_H

#include <stddef.h>

/* How well an output called `have` answers to the name `want`: 2 the same
 * name, 1 the compositor's spelling of it, 0 not at all. */
int output_name_rank(const char *have, const char *want);

/* Of n outputs' names, the index of the one `want` names, or -1. A name as
 * given wins over a spelling of it, wherever either is in the list. An entry
 * may be NULL or empty (no output there, or not named yet). */
int output_pick(const char *const *names, int n, const char *want);

#endif
