on run argv
  set targetTTY to item 1 of argv
  with timeout of 5 seconds
    tell application id "com.mitchellh.ghostty"
      repeat with targetTerminal in terminals
        if tty of targetTerminal is targetTTY then
          focus targetTerminal
          return
        end if
      end repeat
      error "Terminal session not found"
    end tell
  end timeout
end run
