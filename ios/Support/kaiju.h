#include <stdint.h>

/// Starts the server; returns its port, or a negative error (see crates/kaiju-ios).
int32_t kaiju_start(const char *root, const char *data, uint16_t port);
/// Reopens the listening socket after the app was suspended. Rooms are kept.
int32_t kaiju_reopen(void);
/// Address printed in join links and the QR code.
void kaiju_set_host(const char *host);
