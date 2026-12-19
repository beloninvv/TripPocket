on run
    set basePath to (POSIX path of (path to home folder)) & "Library/Application Support/HomeServer/"
    set resultText to do shell script "/opt/homebrew/bin/python3 -I -B " & quoted form of (basePath & "watch.py")
    if resultText is not "" then display notification resultText with title "HomeServer"
end run
