package process

import (
	"context"
	"io"
	"os"
	"os/exec"
	"syscall"
	"time"
)

// RunDuplex runs a stdio protocol under the same process guard as RunProcess.
// Protocol streams and the explicit child environment are never copied to logs.
func RunDuplex(ctx context.Context, dir string, argv, env []string, exchange func(io.Writer, io.Reader) error) error {
	target, err := exec.LookPath(argv[0])
	if err != nil {
		return err
	}

	exe, err := os.Executable()
	if err != nil {
		return err
	}

	reader, writer, err := os.Pipe()
	if err != nil {
		return err
	}
	defer reader.Close()
	defer writer.Close()

	args := append([]string{supervisorArgument, target}, argv[1:]...)
	cmd := exec.CommandContext(ctx, exe, args...)
	cmd.Env = env
	cmd.Dir = dir
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.ExtraFiles = []*os.File{reader}
	cmd.Cancel = writer.Close
	cmd.WaitDelay = 2 * time.Second

	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	defer out.Close()

	if err := cmd.Start(); err != nil {
		return err
	}
	reader.Close()

	// The protocol determines success. Closing the liveness pipe explicitly
	// stops the long-lived server and its descendants after the final reply.
	protocolErr := exchange(in, out)
	writer.Close()
	in.Close()
	out.Close()
	_ = cmd.Wait()
	if ctx.Err() != nil {
		return ctx.Err()
	}

	return protocolErr
}
