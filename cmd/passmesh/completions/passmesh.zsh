#compdef passmesh
# zsh completion for passmesh
_passmesh() {
    local output code
    local -a lines folders others
    output=$(passmesh __complete zsh "${(@Q)words[2,CURRENT-1]}" "${(Q)PREFIX}" 2>/dev/null)
    code=$?
    if (( code == 64 )); then
        _files
        return
    fi
    (( code == 0 )) && [[ -n $output ]] || return 1
    lines=("${(@f)output}")
    folders=("${(@M)lines:#*/}")
    others=("${(@)lines:#*/}")
    # -U: passmesh has already matched the candidates.
    (( $#folders )) && compadd -U -S '' -a folders
    (( $#others )) && compadd -U -a others
    return 0
}
if [[ $funcstack[1] == _passmesh ]]; then
    _passmesh "$@"
else
    compdef _passmesh passmesh
fi
