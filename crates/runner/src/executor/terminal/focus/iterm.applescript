on run argv
  set targetTTY to item 1 of argv
  with timeout of 5 seconds
    tell application id "com.googlecode.iterm2"
      repeat with targetWindow in windows
        repeat with targetTab in tabs of targetWindow
          repeat with targetSession in sessions of targetTab
            if tty of targetSession is targetTTY then
              select targetSession
              select targetTab
              set index of targetWindow to 1
              activate
              return
            end if
          end repeat
        end repeat
      end repeat
      error "Terminal session not found"
    end tell
  end timeout
end run
