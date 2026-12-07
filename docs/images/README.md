# README diagrams

The flow diagrams in the root README are pre-rendered SVGs, so the README can show them at half the column width. Each `.mmd` file is the source. After editing one, regenerate its light and dark SVGs from this folder:

```sh
for f in implement-loop two-axis-review; do
  npx -y @mermaid-js/mermaid-cli@11 -i $f.mmd -o $f-light.svg -c mermaid-config.json -t default -b transparent
  npx -y @mermaid-js/mermaid-cli@11 -i $f.mmd -o $f-dark.svg -c mermaid-config.json -t dark -b transparent
done
```

`mermaid-config.json` turns off HTML labels, so the text is plain SVG and renders inside an `<img>`.
