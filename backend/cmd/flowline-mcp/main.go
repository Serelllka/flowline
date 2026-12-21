package main

import (
	"context"
	"flag"
	"fmt"
	"os"

	"flowline/internal/mcp"
)

func main() {
	url := flag.String("url", "http://127.0.0.1:4173", "локальный HTTP-адрес действующего Flowline")
	write := flag.Bool("allow-write", false, "разрешить сохранение пайплайнов")
	run := flag.Bool("allow-run", false, "разрешить запуск AI и команд, паузу, отмену и продолжение")
	flag.Parse()
	if flag.NArg() != 0 {
		fmt.Fprintln(os.Stderr, "flowline-mcp принимает только именованные параметры")
		os.Exit(2)
	}

	if err := mcp.Serve(context.Background(), os.Stdin, os.Stdout, *url, mcp.Permissions{Write: *write, Run: *run}); err != nil {
		fmt.Fprintln(os.Stderr, "flowline-mcp:", err)
		os.Exit(1)
	}
}
