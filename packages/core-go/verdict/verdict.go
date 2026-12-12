package verdict

import "errors"

var negative = errors.New("negative verdict")

func Positive[O any](report O) (O, error) {
	return report, nil
}

func Negative[O any](report O) (O, error) {
	return report, negative
}

func IsNegative(err error) bool {
	return err == negative
}
