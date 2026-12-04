# Optional Android app lock

Enable the lock in Agent account privacy settings. Android confirms the phone's
existing credential when enabling or disabling the lock. Android 11 and later
can use strong biometrics or the device credential. Older releases use the
system credential screen. The setting is local to the installed app.

An enabled lock covers the WebView on startup and after the Activity stops.
Android's secure-window flag hides the task snapshot and blocks capture.
New notifications hide previews while enabled. A notification, share, Quick Tap
or file picker result remains subject to its existing admission and waits for
unlock. Cancellation or a missing device credential keeps the app locked.
An owner can restore the device credential from Android Settings.

Qualify a packaged APK with Android authentication, task switching,
notification taps, the share sheet, file pickers and Quick Tap. Verify the gate
and settings with focused tests before attempting the physical-device check.
