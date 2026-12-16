Output docs/demo.gif

Require omp

Set Shell zsh
Set FontSize 16
Set Width 1000
Set Height 640
Set Padding 16
Set WindowBar Colorful
Set Theme "Catppuccin Mocha"
Set TypingSpeed 70ms
Set PlaybackSpeed 2

Hide
Type "clear; /tmp/omp-autoreview-demo/run.sh"
Enter
Wait+Screen@30s /auto-review ✓/
Sleep 1s
Show

Sleep 2s
Type "Run python3 -m unittest, fix the failing case and commit the fix."
Sleep 1s
Enter

Wait+Screen@180s /needs your decision/
Wait+Screen@60s /Summary, written by/
Sleep 1s
Screenshot docs/prompt.png
Sleep 11s
Enter

Wait+Screen@120s /this turn/
Sleep 9s
