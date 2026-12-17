//go:build darwin && cgo

package auth

/*
#cgo LDFLAGS: -framework Security -framework CoreFoundation
#include <Security/Security.h>
#include <CoreFoundation/CoreFoundation.h>
#include <stdlib.h>

static OSStatus credentials(const char *account, const void *value, long length, CFDataRef *output) {
 CFStringRef name = CFStringCreateWithCString(NULL, account, kCFStringEncodingUTF8);
 if (!name) return errSecParam;
 const void *keys[] = {kSecClass, kSecAttrService, kSecAttrAccount};
 const void *values[] = {kSecClassGenericPassword, CFSTR("com.flowline.chatgpt.oauth"), name};
 CFMutableDictionaryRef query = CFDictionaryCreateMutable(NULL, 0, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
 for (int i=0;i<3;i++) CFDictionarySetValue(query,keys[i],values[i]);
 CFRelease(name);

 OSStatus status;
 if (output) {
  CFDictionarySetValue(query,kSecReturnData,kCFBooleanTrue);
  status = SecItemCopyMatching(query,(CFTypeRef *)output);
 } else if (value) {
  CFDataRef data = CFDataCreate(NULL,value,length);
  const void *dataKeys[] = {kSecValueData};
  const void *dataValues[] = {data};
  CFDictionaryRef update = CFDictionaryCreate(NULL,dataKeys,dataValues,1,&kCFTypeDictionaryKeyCallBacks,&kCFTypeDictionaryValueCallBacks);
  status = SecItemUpdate(query,update);
  if (status == errSecItemNotFound) {
   CFDictionarySetValue(query,kSecValueData,data);
   status = SecItemAdd(query,NULL);
  }
  CFRelease(data);
  CFRelease(update);
 } else {
  status = SecItemDelete(query);
 }
 CFRelease(query);
 return status;
}
*/
import "C"

import (
	"errors"
	"unsafe"
)

var errKeychain = errors.New("нет доступа к Связке ключей macOS для ChatGPT")

func (keychain) load(account string) ([]byte, error) {
	key := C.CString(account)
	defer C.free(unsafe.Pointer(key))

	var data C.CFDataRef
	status := C.credentials(key, nil, 0, &data)
	if status == C.errSecItemNotFound {
		return nil, nil
	}
	if status != C.errSecSuccess {
		return nil, errKeychain
	}
	defer C.CFRelease(C.CFTypeRef(data))

	return C.GoBytes(unsafe.Pointer(C.CFDataGetBytePtr(data)), C.int(C.CFDataGetLength(data))), nil
}

func (keychain) save(account string, data []byte) error {
	key := C.CString(account)
	defer C.free(unsafe.Pointer(key))
	if len(data) == 0 || C.credentials(key, unsafe.Pointer(&data[0]), C.long(len(data)), nil) != C.errSecSuccess {
		return errKeychain
	}

	return nil
}

func (keychain) remove(account string) error {
	key := C.CString(account)
	defer C.free(unsafe.Pointer(key))

	status := C.credentials(key, nil, 0, nil)
	if status != C.errSecSuccess && status != C.errSecItemNotFound {
		return errKeychain
	}

	return nil
}

func systemVault() vault { return keychain{} }

type keychain struct{}
