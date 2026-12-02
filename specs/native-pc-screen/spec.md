# Native PC screen sharing

A signed-in person opens **Computer** for a Mico bound to their paired Windows
Desktop. **View screen** asks the person at that PC once to share its main
display. A second native prompt grants keyboard and mouse control. Returning
control keeps the screen visible. Closing the viewer or pressing
Ctrl+Shift+F12 on the PC stops sharing.

The Computer RPC verifies the Mico and binds the viewer nonce to the authenticated
session, Space and Mico. The account relay dispatches it to the Desktop already
bound to the Mico, only after the Desktop has advertised native screen support.
The local native host approves and owns the session, one at a time across all
Spaces and accounts. The stop shortcut must register before capture. A lost
viewer expires after 12 seconds without a frame request and a session expires
after 10 minutes. Locking or suspending the PC, ending host access, closing
Desktop or preparing a Desktop update stops sharing. The native host checks
that the Windows session is active and unlocked before approving, capturing or
sending input.

The Windows host captures bounded JPEGs from the selected primary display and
sends its cursor position with each frame. Sharing keeps the display awake.
A geometry change or consecutive missing or completely black frames end the
session. Frames pass through the authenticated relay in memory. The route sends
`Cache-Control: private, no-store`. Screen contents and input are transient and
must stay out of logs, chat attachments and run history. Existing isolated
desktop, browser handoff and teaching flows use their existing screen session.

The Windows host accepts bounded clicks, drags, wheel and keyboard events after
control is approved. It refuses keys if the foreground window is on another
display. New native agent work and commands are refused while the person holds
control. Sharing ends before the native password-manager prompt.

Qualify on two devices with the installed Windows Desktop and its normal
account pairing. Confirm that the viewer shows changing pixels from the PC,
that a harmless click and keystroke reach a test window, that control release
keeps viewing, and that lock, disconnect and the emergency stop all end the
session. Check the same account in a second signed-in session and another Space
for viewer isolation. The first implementation serves the primary display,
at roughly one frame per second. Smooth video, audio and
hosts on macOS and Linux require their own qualification.

Run `node scripts/verify-native-screen.mjs` from `src/agent/apps/desktop` on
an unlocked Windows desktop to check native capture and input against a
temporary test window before testing the paired devices.
