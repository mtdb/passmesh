# fish completion for passmesh
function __passmesh_complete
    set -l typed (commandline -opc)
    set -l word (commandline -ct)
    # Remove the quoting that is still in the unfinished word.
    if string match -qr '^["\']' -- $word
        set word (string sub -s 2 -- $word)
    else
        set word (string unescape -- $word)
    end
    set -l output (passmesh __complete fish $typed[2..] "$word" 2>/dev/null)
    set -l code $status
    if test $code -eq 64
        __fish_complete_path "$word"
    else if test $code -eq 0; and set -q output[1]
        printf '%s\n' $output
    end
end
complete -c passmesh -f -a '(__passmesh_complete)'
