#include <android/log.h>
#include <android/native_activity.h>
#include <dlfcn.h>
#include <errno.h>
#include <jni.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define LOG_TAG "IngotHorizonBootstrap"
#define EXTRA_TICKET "me.odean.ingot.HORIZON_TICKET"
#define EXTRA_HOME "me.odean.ingot.HORIZON_HOME"
#define EXTRA_RUNTIME "me.odean.ingot.HORIZON_RUNTIME"

typedef void (*HorizonActivityOnCreate)(ANativeActivity *, void *, size_t);

static int is_valid_ticket(const char *ticket) {
  if (strlen(ticket) != 36) {
    return 0;
  }

  for (const char *character = ticket; *character != '\0'; character++) {
    if ((*character < '0' || *character > '9') &&
        (*character < 'a' || *character > 'f') &&
        (*character < 'A' || *character > 'F') && *character != '-') {
      return 0;
    }
  }

  return 1;
}

static void append_bootstrap_log(const char *home, const char *ticket,
                                 const char *detail) {
  char log_path[PATH_MAX];
  const int length = snprintf(log_path, sizeof(log_path),
                              "%s/horizon-launch/%s.log", home, ticket);
  if (length <= 0 || length >= (int)sizeof(log_path)) {
    return;
  }
  FILE *log_file = fopen(log_path, "a");
  if (log_file == NULL) {
    return;
  }
  fprintf(log_file, "[ERROR] %s: %s\n", LOG_TAG, detail);
  fflush(log_file);
  fclose(log_file);
}

static void report_load_failure(const char *home, const char *ticket,
                                const char *detail) {
  if (detail != NULL && detail[0] != '\0') {
    append_bootstrap_log(home, ticket, detail);
  }
  char status_path[PATH_MAX];
  char temporary_path[PATH_MAX];
  const int status_length = snprintf(status_path, sizeof(status_path),
                                     "%s/horizon-launch/%s.status.json", home,
                                     ticket);
  const int temporary_length = snprintf(temporary_path, sizeof(temporary_path),
                                        "%s/horizon-launch/%s.status.XXXXXX", home,
                                        ticket);
  if (status_length <= 0 || status_length >= (int)sizeof(status_path) ||
      temporary_length <= 0 ||
      temporary_length >= (int)sizeof(temporary_path)) {
    __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, "Launch status path is too long");
    return;
  }

  const int fd = mkstemp(temporary_path);
  if (fd < 0) {
    __android_log_print(ANDROID_LOG_ERROR, LOG_TAG,
                        "Could not create temporary launch status: errno %d", errno);
    return;
  }
  FILE *status = fdopen(fd, "w");
  int publish_error = 0;
  if (status == NULL) {
    publish_error = errno;
    close(fd);
  } else {
    if (fputs("{\"state\":\"failed\",\"message\":\"Could not load the selected "
              "Horizon Android runtime.\"}", status) == EOF ||
        fflush(status) == EOF || fsync(fd) != 0) {
      publish_error = errno;
    }
    if (fclose(status) == EOF && publish_error == 0) {
      publish_error = errno;
    }
  }
  if (publish_error == 0) {
    if (rename(temporary_path, status_path) == 0) {
      return;
    }
    publish_error = errno;
  }
  __android_log_print(ANDROID_LOG_ERROR, LOG_TAG,
                      "Could not publish launch status: errno %d", publish_error);
  if (unlink(temporary_path) != 0 && errno != ENOENT) {
    __android_log_print(ANDROID_LOG_ERROR, LOG_TAG,
                        "Could not remove temporary launch status: errno %d", errno);
  }
}

static int copy_intent_extra(ANativeActivity *activity, const char *key,
                             char *destination, size_t capacity) {
  JNIEnv *environment = activity->env;
  jclass activity_class = (*environment)->GetObjectClass(environment, activity->clazz);
  if (activity_class == NULL) {
    (*environment)->ExceptionClear(environment);
    return 0;
  }
  jmethodID get_intent = (*environment)->GetMethodID(
      environment, activity_class, "getIntent", "()Landroid/content/Intent;");
  if (get_intent == NULL) {
    (*environment)->ExceptionClear(environment);
    (*environment)->DeleteLocalRef(environment, activity_class);
    return 0;
  }
  jobject intent = (*environment)->CallObjectMethod(environment, activity->clazz, get_intent);
  (*environment)->DeleteLocalRef(environment, activity_class);
  if (intent == NULL || (*environment)->ExceptionCheck(environment)) {
    (*environment)->ExceptionClear(environment);
    if (intent != NULL) {
      (*environment)->DeleteLocalRef(environment, intent);
    }
    return 0;
  }

  jclass intent_class = (*environment)->GetObjectClass(environment, intent);
  if (intent_class == NULL) {
    (*environment)->ExceptionClear(environment);
    (*environment)->DeleteLocalRef(environment, intent);
    return 0;
  }
  jmethodID get_string_extra = (*environment)->GetMethodID(
      environment, intent_class, "getStringExtra",
      "(Ljava/lang/String;)Ljava/lang/String;");
  if (get_string_extra == NULL) {
    (*environment)->ExceptionClear(environment);
    (*environment)->DeleteLocalRef(environment, intent_class);
    (*environment)->DeleteLocalRef(environment, intent);
    return 0;
  }
  jstring java_key = (*environment)->NewStringUTF(environment, key);
  jstring value = NULL;
  if (java_key != NULL) {
    value = (jstring)(*environment)->CallObjectMethod(environment, intent,
                                                       get_string_extra, java_key);
  }
  (*environment)->DeleteLocalRef(environment, intent_class);
  (*environment)->DeleteLocalRef(environment, intent);
  if (java_key != NULL) {
    (*environment)->DeleteLocalRef(environment, java_key);
  }
  if (value == NULL || (*environment)->ExceptionCheck(environment)) {
    (*environment)->ExceptionClear(environment);
    if (value != NULL) {
      (*environment)->DeleteLocalRef(environment, value);
    }
    return 0;
  }

  const char *utf_value = (*environment)->GetStringUTFChars(environment, value, NULL);
  if (utf_value == NULL) {
    (*environment)->ExceptionClear(environment);
    (*environment)->DeleteLocalRef(environment, value);
    return 0;
  }
  const size_t value_length = strlen(utf_value);
  const int fits = value_length < capacity;
  if (fits) {
    memcpy(destination, utf_value, value_length + 1);
  }
  (*environment)->ReleaseStringUTFChars(environment, value, utf_value);
  (*environment)->DeleteLocalRef(environment, value);
  return fits;
}

static int resolve_runtime_path(const char *path, const char *home,
                                char canonical_path[PATH_MAX]) {
  char canonical_root[PATH_MAX];
  char expected_root[PATH_MAX];
  const int root_size = snprintf(expected_root, sizeof(expected_root),
                                 "%s/engines/horizon-android", home);
  if (root_size < 0 || root_size >= (int)sizeof(expected_root)) {
    return 0;
  }
  if (realpath(path, canonical_path) == NULL ||
      realpath(expected_root, canonical_root) == NULL) {
    return 0;
  }

  const size_t root_length = strlen(canonical_root);
  if (strncmp(canonical_path, canonical_root, root_length) != 0 ||
      canonical_path[root_length] != '/') {
    return 0;
  }
  const size_t path_length = strlen(canonical_path);
  const char *required_suffix = "/libhorizon_runtime.so";
  const size_t suffix_length = strlen(required_suffix);
  if (path_length <= suffix_length ||
      strcmp(canonical_path + path_length - suffix_length, required_suffix) != 0) {
    return 0;
  }

  struct stat metadata;
  if (stat(canonical_path, &metadata) != 0 || !S_ISREG(metadata.st_mode) ||
      (metadata.st_mode & (S_IWUSR | S_IWGRP | S_IWOTH)) != 0) {
    return 0;
  }
  return 1;
}

__attribute__((visibility("default")))
void ANativeActivity_onCreate(ANativeActivity *activity, void *saved_state,
                              size_t saved_state_size) {
  char ticket[64] = {0};
  char home[PATH_MAX] = {0};
  char runtime_path[PATH_MAX] = {0};
  char canonical_path[PATH_MAX];
  if (!copy_intent_extra(activity, EXTRA_TICKET, ticket, sizeof(ticket)) ||
      !is_valid_ticket(ticket) ||
      !copy_intent_extra(activity, EXTRA_HOME, home, sizeof(home)) || home[0] != '/') {
    __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, "Horizon launch identity is invalid");
    ANativeActivity_finish(activity);
    return;
  }

  if (!copy_intent_extra(activity, EXTRA_RUNTIME, runtime_path,
                         sizeof(runtime_path)) ||
      !resolve_runtime_path(runtime_path, home, canonical_path)) {
    __android_log_print(ANDROID_LOG_ERROR, LOG_TAG,
                        "The selected Horizon runtime path is invalid");
    report_load_failure(home, ticket, "The selected Horizon runtime path is invalid");
    ANativeActivity_finish(activity);
    return;
  }

  void *runtime = dlopen(canonical_path, RTLD_NOW | RTLD_LOCAL);
  if (runtime == NULL) {
    const char *load_error = dlerror();
    char message[512];
    snprintf(message, sizeof(message),
             "Could not load the selected Horizon runtime: %s",
             load_error != NULL ? load_error : "unknown loader error");
    __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, "%s", message);
    report_load_failure(home, ticket, message);
    ANativeActivity_finish(activity);
    return;
  }

  dlerror();
  HorizonActivityOnCreate on_create =
      (HorizonActivityOnCreate)dlsym(runtime, "ANativeActivity_onCreate");
  const char *symbol_error = dlerror();
  if (symbol_error != NULL || on_create == NULL) {
    char message[512];
    snprintf(message, sizeof(message),
             "Selected Horizon runtime has no native entry point: %s",
             symbol_error != NULL ? symbol_error : "null symbol address");
    __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, "%s", message);
    report_load_failure(home, ticket, message);
    dlclose(runtime);
    ANativeActivity_finish(activity);
    return;
  }

  // NativeActivity callbacks registered by the runtime need its code to stay loaded.
  on_create(activity, saved_state, saved_state_size);
}
