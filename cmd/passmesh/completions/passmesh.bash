# bash completion for passmesh
_passmesh() {
    local output code
    COMPREPLY=()
    output=$(passmesh __complete bash "$COMP_WORDBREAKS" "${COMP_LINE:0:COMP_POINT}" 2>/dev/null)
    code=$?
    if [[ $code -eq 64 ]]; then
        compopt -o default
        return
    fi
    [[ $code -eq 0 && -n $output ]] || return
    mapfile -t COMPREPLY <<<"$output"
    if [[ ${#COMPREPLY[@]} -eq 1 && ${COMPREPLY[0]} == */ ]]; then
        compopt -o nospace
    fi
}
complete -F _passmesh passmesh
