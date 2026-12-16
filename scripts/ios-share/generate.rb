#!/usr/bin/env ruby
# 生成仅用于导出 iOS Share Extension（NuwaxShare.appex）的开发工程；不编译、不替换基座。
require 'xcodeproj'
require 'json'
require 'fileutils'
require 'optparse'

options = {}
OptionParser.new do |p|
  p.on('--bundle-id ID') { |v| options[:bundle] = v }
  p.on('--app-group ID') { |v| options[:group] = v }
  p.on('--team ID') { |v| options[:team] = v }
  p.on('--host-profile NAME') { |v| options[:host_profile] = v }
  p.on('--extension-profile NAME') { |v| options[:extension_profile] = v }
  p.on('--output DIR') { |v| options[:output] = v }
end.parse!

%i[bundle group team host_profile extension_profile].each do |key|
  abort "Missing --#{key.to_s.tr('_', '-')}" if options[key].to_s.empty?
end
abort 'App Group must start with group.' unless options[:group].start_with?('group.')

root = File.expand_path('../..', __dir__)
output = File.expand_path(options[:output] || File.join(root, 'out/ios-share'))
abort "Output already exists: #{output}" if File.exist?(output)
FileUtils.mkdir_p(output)

project = Xcodeproj::Project.new(File.join(output, 'NuwaxShare.xcodeproj'))
host = project.new_target(:application, 'NuwaxShareHost', :ios, '15.0')
extension = project.new_target(:app_extension, 'NuwaxShare', :ios, '15.0')
host.add_dependency(extension)
embed = host.new_copy_files_build_phase('Embed App Extensions')
embed.dst_subfolder_spec = '13'
embed.add_file_reference(extension.product_reference).settings = { 'ATTRIBUTES' => ['RemoveHeadersOnCopy'] }

version = JSON.parse(File.read(File.join(root, 'manifest.json')))
version_name = version.fetch('versionName').to_s
version_code = version.fetch('versionCode').to_s
extension_bundle_id = "#{options[:bundle]}.share"

[host, extension].each do |target|
  ext = target == extension
  source_files = ext ? %w[ShareViewController.swift ShareInboxWriter.swift] : %w[HostApp.swift]
  source_files.each do |name|
    FileUtils.cp(File.join(root, 'native/ios-share', name), output)
    target.source_build_phase.add_file_reference(project.main_group.new_file(name))
  end

  entitlements = { 'com.apple.security.application-groups' => [options[:group]] }
  Xcodeproj::Plist.write_to_path(entitlements, File.join(output, "#{target.name}.entitlements"))

  plist = {
    'CFBundleDisplayName' => ext ? '女娲伙伴' : 'Nuwax Share Host',
    'CFBundleIdentifier' => '$(PRODUCT_BUNDLE_IDENTIFIER)',
    'CFBundleExecutable' => '$(EXECUTABLE_NAME)',
    'CFBundleName' => '$(PRODUCT_NAME)',
    'CFBundlePackageType' => ext ? 'XPC!' : 'APPL',
    'CFBundleShortVersionString' => version_name,
    'CFBundleVersion' => version_code
  }
  if ext
    plist['NSExtension'] = {
      'NSExtensionPointIdentifier' => 'com.apple.share-services',
      'NSExtensionPrincipalClass' => '$(PRODUCT_MODULE_NAME).ShareViewController',
      'NSExtensionAttributes' => {
        'NSExtensionActivationRule' => {
          'NSExtensionActivationSupportsText' => true,
          'NSExtensionActivationSupportsWebURLWithMaxCount' => 1,
          'NSExtensionActivationSupportsImageWithMaxCount' => 9,
          'NSExtensionActivationSupportsMovieWithMaxCount' => 1,
          'NSExtensionActivationSupportsFileWithMaxCount' => 10
        }
      }
    }
  else
    plist['UILaunchScreen'] = {}
  end
  Xcodeproj::Plist.write_to_path(plist, File.join(output, "#{target.name}-Info.plist"))

  target.build_configurations.each do |config|
    config.build_settings.merge!({
      'PRODUCT_BUNDLE_IDENTIFIER' => ext ? extension_bundle_id : options[:bundle],
      'SWIFT_VERSION' => '5.0',
      'IPHONEOS_DEPLOYMENT_TARGET' => '15.0',
      'TARGETED_DEVICE_FAMILY' => '1,2',
      'DEVELOPMENT_TEAM' => options[:team],
      'CODE_SIGN_STYLE' => 'Manual',
      'PROVISIONING_PROFILE_SPECIFIER' => ext ? options[:extension_profile] : options[:host_profile],
      'INFOPLIST_FILE' => "#{target.name}-Info.plist",
      'CODE_SIGN_ENTITLEMENTS' => "#{target.name}.entitlements",
      'MARKETING_VERSION' => version_name,
      'CURRENT_PROJECT_VERSION' => version_code,
      'APPLICATION_EXTENSION_API_ONLY' => ext ? 'YES' : 'NO',
      'LD_RUNPATH_SEARCH_PATHS' => ['$(inherited)', '@executable_path/Frameworks', '@executable_path/../../Frameworks'],
      'SKIP_INSTALL' => ext ? 'YES' : 'NO'
    })
  end
end

project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(host)
scheme.set_launch_target(host)
scheme.save_as(project.path, 'NuwaxShareHost', true)
puts "Generated #{output}. Run xcodebuild with the matching host / extension provisioning profiles."
