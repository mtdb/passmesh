#compdef passmesh
# zsh completion for passmesh
# Color the displayed matches in this completion group. The group pattern keeps
# the rule local to passmesh folder candidates; the inserted words stay plain.
zmodload -i zsh/complist
_passmesh_set_folder_colors() {
    local -a colors
    zstyle -a ':completion:*:default' list-colors colors || colors=()
    colors+=('=(passmesh-folders)*/=34')
    zstyle ':completion:*:default' list-colors "${colors[@]}"
}
_passmesh_set_folder_colors
unfunction _passmesh_set_folder_colors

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
    # Keep directory candidates in their own group for zsh's list-colors rule.
    (( $#folders )) && compadd -U -S '' -J passmesh-folders \
        -a folders
    (( $#others )) && compadd -U -J passmesh-other -a others
    return 0
}
if [[ $funcstack[1] == _passmesh ]]; then
    _passmesh "$@"
else
    compdef _passmesh passmesh
fi
